// TownRoom：一个小镇一个 Durable Object 实例（idFromName(slug)）。
// 在线玩家、视野区块、靠近成组、聊天、WebRTC 信令、菜地（DO 的 SQLite）。
// 用 Hibernation WebSocket：内存状态会丢，身份和最近位置存在连接附件里，醒来后按附件恢复。
import { DurableObject } from 'cloudflare:workers';
import type { Env } from './env';
import { directoryOf } from './env';
import {
  BATCH_MS, CHAT_MAX, FOOT_DY, SIG_MAX, SLUG_RE, TILE,
  type ClientMsg, type Dir, type Ev, type PlotState, type ServerMsg,
} from '../../shared/protocol';
import { cellAt, cellCenter, parseTmj, type ParsedMap, type Tmj } from '../../shared/tmj';
import { BUILD_COST, refundOf, type BuildBlock, type BuildSpec } from '../../shared/build';
import { CROPS, ITEM_NAMES, plotCost, seedOf, stationPrice } from '../../shared/items';
import { blockedCells, checkErase, checkPlace, parseBuildSpec } from './build';
import { ledgerReason } from './market';
import {
  GroupSim, RateLimiter, defaultViewport, diffVisible, nearestOpenCell, newMoveState, sameSet, validateMove, zoneOf, zonesOfViewport,
  type GroupDelta, type MoveState,
} from './sim';

const MAX_MSG_BYTES = 32 * 1024;
const NAME_MAX = 32;

/** 存在 WebSocket 附件里的内容（≤2KB），DO 休眠醒来后靠它恢复 */
interface Attachment { id: string; uid: string; name: string; skin: string; slug: string; x: number; y: number; d: Dir; m: 0 | 1 }

/** 内存中的连接状态 */
interface Conn {
  ws: WebSocket;
  info: Attachment;
  mv: MoveState;
  zones: Set<number>;
  visible: Set<string>;     // 当前视野内的其他玩家 id
  queue: Ev[];
  timer: ReturnType<typeof setTimeout> | null;
  chatLimit: RateLimiter;
  emoteLimit: RateLimiter;
  sigLimit: RateLimiter;
  plotLimit: RateLimiter;
}

type PlotRow = { id: string; owner: string | null; owner_name: string | null; crop: string | null; planted_at: number | null; ready_at: number | null };

const isDir = (d: unknown): d is Dir => d === 0 || d === 1 || d === 2 || d === 3;
const dirOf = (d: unknown): Dir => (isDir(d) ? d : 0);
const err = (code: string, msg: string): string => JSON.stringify({ t: 'err', code, msg } satisfies ServerMsg);

export class TownRoom extends DurableObject<Env> {
  private conns = new Map<string, Conn>();
  private groups = new GroupSim();
  private map: ParsedMap | null = null;
  private mapLoading: Promise<void> | null = null;
  private mapUrl = '';
  private specialty: string | null = null;
  private slug = '';
  /** 正在做异步操作（买地/扣种子/发收获物）的地块，防止并发重入 */
  private busyPlots = new Set<string>();
  /** 正在买地的用户。同一人同时只能买一块，否则并发两笔会绕过「每人一块」 */
  private busyUsers = new Set<string>();
  /** 这份地图的 build.json。null 表示没有或整份不合法，这个镇不能盖房。 */
  private build: BuildSpec | null = null;
  /** 玩家实心方块盖住的 2D 格。底图 blocked 不动，移动校验两边一起看。 */
  private overlay = new Set<number>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS plots (
         id TEXT PRIMARY KEY, owner TEXT, owner_name TEXT, crop TEXT, planted_at INTEGER, ready_at INTEGER)`,
    );
    ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS lot_blocks (
         plot_id TEXT NOT NULL, cell INTEGER NOT NULL, kind TEXT NOT NULL, color INTEGER NOT NULL,
         rot INTEGER NOT NULL, style INTEGER NOT NULL, seq INTEGER NOT NULL,
         PRIMARY KEY (plot_id, cell))`,
    );
    // 方块序号只增不减：拆掉最上面一块后不复用它的 seq（#24 F4）
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS build_meta (k TEXT PRIMARY KEY, v INTEGER NOT NULL)`);
    // 已有方块、还没有计数行的老 DO：先把计数器设成现存最大 seq，第一次拆最上面一块也不会复用（#27 L1）
    ctx.storage.sql.exec("INSERT OR IGNORE INTO build_meta (k, v) SELECT 'seq', COALESCE(MAX(seq), 0) FROM lot_blocks");
    // 心跳直接由运行时应答，不唤醒 DO
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"t":"ping"}', '{"t":"pong"}'));
  }

  // ───────────── 入口：WebSocket 升级 ─────────────

  async fetch(req: Request): Promise<Response> {
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
    const uid = req.headers.get('X-Town-Uid') ?? '';
    const slug = req.headers.get('X-Town-Slug') ?? '';
    if (!uid || !SLUG_RE.test(slug)) return new Response('bad request', { status: 400 });
    const name = decodeURIComponent(req.headers.get('X-Town-Name') ?? '').slice(0, NAME_MAX) || 'guest';
    const skin = decodeURIComponent(req.headers.get('X-Town-Skin') ?? '').slice(0, 32) || 'default';
    const entry = decodeURIComponent(req.headers.get('X-Town-Entry') ?? '').slice(0, 64) || null;

    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.ctx.acceptWebSocket(server);

    try {
      await this.ensureMap(slug);
    } catch (e) {
      server.send(err('map', `地图加载失败：${e instanceof Error ? e.message : String(e)}`));
      server.close(1011, 'map load failed');
      return new Response(null, { status: 101, webSocket: client });
    }
    this.restoreConns();
    this.kickDuplicate(uid);

    const spawn = this.pickSpawn(entry);
    const info: Attachment = { id: uid, uid, name, skin, slug, x: spawn.x, y: spawn.y, d: spawn.d, m: 0 };
    server.serializeAttachment(info);
    const c = this.newConn(server, info);
    this.conns.set(info.id, c);

    const welcome: ServerMsg = {
      t: 'welcome', you: { id: info.id, name, skin }, slug, mapUrl: this.mapUrl,
      spawn, plots: this.allPlots(), online: this.conns.size, blocks: this.allBlocks(),
    };
    server.send(JSON.stringify(welcome));

    // 初始视野：以出生点为中心的默认视口；先收视野内所有人的 j，再让别人看到自己
    c.zones = zonesOfViewport(defaultViewport(spawn.x, spawn.y)) ?? new Set();
    this.refreshViewer(c);
    this.refreshSubject(c);
    this.applyGroupDelta(this.groups.upsert(info.id, info.x, info.y, false, this.isSilent(info.x, info.y)));
    this.reportOnline();
    return new Response(null, { status: 101, webSocket: client });
  }

  // ───────────── Hibernation 回调 ─────────────

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const att = ws.deserializeAttachment() as Attachment | null;
    if (!att) { ws.close(1008, 'no session'); return; }
    // 单条消息过大：直接断开
    const size = typeof message === 'string' ? message.length : message.byteLength;
    if (size > MAX_MSG_BYTES) { ws.close(1009, 'message too big'); return; }
    if (typeof message !== 'string') return; // 只收文本
    try { await this.ensureMap(att.slug); } catch { ws.close(1011, 'map unavailable'); return; }
    this.restoreConns();
    const c = this.conns.get(att.id);
    if (!c || c.ws !== ws) return; // 已被顶掉的旧连接

    let msg: unknown;
    try { msg = JSON.parse(message); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    const m = msg as Record<string, unknown>;
    switch (m.t) {
      case 'mv': this.onMove(c, m); break;
      case 'chat': this.onChat(c, m); break;
      case 'sig': this.onSig(c, m); break;
      case 'plot': await this.onPlot(c, m); break;
      case 'build': await this.onBuild(c, m); break;
      case 'buy': await this.onBuy(c, m); break;
      case 'emote': this.onEmote(c, m); break;
      case 'ping': break; // 正常由自动应答处理
      default: break;
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> { this.dropWs(ws); }
  async webSocketError(ws: WebSocket): Promise<void> { this.dropWs(ws); }

  private dropWs(ws: WebSocket) {
    const att = ws.deserializeAttachment() as Attachment | null;
    if (!att) return;
    this.restoreConns();
    const c = this.conns.get(att.id);
    if (!c || c.ws !== ws) return; // 已被新连接取代
    this.removeConn(c);
    this.reportOnline();
  }

  // ───────────── 连接管理 ─────────────

  private newConn(ws: WebSocket, info: Attachment): Conn {
    return {
      ws, info, mv: newMoveState(info.x, info.y, Date.now()), zones: new Set(), visible: new Set(), queue: [], timer: null,
      chatLimit: new RateLimiter(8, 10_000), emoteLimit: new RateLimiter(8, 10_000),
      sigLimit: new RateLimiter(120, 10_000), plotLimit: new RateLimiter(20, 10_000),
    };
  }

  /** DO 休眠醒来后，内存里没有连接：按附件恢复（位置、身份）。视野等下一次 mv 带 vp 再建立。 */
  private restoreConns() {
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as Attachment | null;
      if (!att || this.conns.has(att.id)) continue;
      const c = this.newConn(ws, att);
      this.conns.set(att.id, c);
      this.groups.upsert(att.id, att.x, att.y, false, this.isSilent(att.x, att.y)); // 不广播：醒来不改变现有分组展示
    }
  }

  /** 同一个 uid 再次连接：踢掉旧连接 */
  private kickDuplicate(uid: string) {
    const old = this.conns.get(uid);
    if (!old) return;
    this.removeConn(old);
    try { old.ws.send(err('replaced', '你在别处登录了')); old.ws.close(4000, 'replaced'); } catch { /* 已断开 */ }
  }

  private removeConn(c: Conn) {
    if (c.timer) clearTimeout(c.timer);
    this.conns.delete(c.info.id);
    for (const q of this.conns.values()) {
      if (q.visible.delete(c.info.id)) this.push(q, { k: 'l', id: c.info.id });
    }
    this.applyGroupDelta(this.groups.remove(c.info.id));
  }

  private reportOnline() {
    const n = this.conns.size, slug = this.slug;
    if (!slug) return;
    this.ctx.waitUntil(directoryOf(this.env).reportOnline(slug, n).catch(() => { /* 目录暂不可用，不影响房间 */ }));
  }

  // ───────────── 地图 ─────────────

  private ensureMap(slug: string): Promise<void> {
    if (this.map && this.slug === slug) return Promise.resolve();
    if (!this.mapLoading) {
      this.mapLoading = this.loadMap(slug).finally(() => { this.mapLoading = null; });
    }
    return this.mapLoading;
  }

  /** 先 R2（TOWN_FILES）再静态资源。required 时缺失或失败抛错；否则只有 404 当成没有这个文件，别的失败照样抛错（#27 L4）。 */
  private async readMapFile(path: string, required: boolean): Promise<string | null> {
    let text: string | null = null;
    const m = path.match(/^\/maps\/(.+)$/);
    if (m && !m[1]!.includes('..')) {
      const obj = await this.env.TOWN_FILES.get(`maps/${decodeURIComponent(m[1]!)}`);
      if (obj) text = await obj.text();
    }
    if (text === null) {
      const res = await this.env.ASSETS.fetch(new Request('https://assets.local' + path));
      if (!res.ok) {
        if (!required && res.status === 404) return null;
        throw new Error(`地图文件读取失败 (${res.status})`);
      }
      text = await res.text();
    }
    return text;
  }

  private async loadMap(slug: string): Promise<void> {
    const meta = await directoryOf(this.env).town(slug);
    if (!meta) throw new Error('小镇不存在');
    const path = meta.mapUrl.startsWith('/') ? meta.mapUrl : new URL(meta.mapUrl, 'https://assets.local').pathname;
    const text = await this.readMapFile(path, true);
    const map = parseTmj(JSON.parse(text!) as Tmj);
    const buildPath = path.replace(/[^/]+$/, 'build.json');
    let spec: BuildSpec | null = null;
    if (buildPath !== path) {
      try {
        const raw = await this.readMapFile(buildPath, false);
        if (raw != null) {
          try { spec = parseBuildSpec(JSON.parse(raw), map.cols, map.rows); }
          catch { spec = null; }
          if (!spec) console.error('build.json invalid', buildPath);
        }
      } catch (e) {
        // 读取出错（不是文件不存在、也不是内容不合法）就让这次加载失败，下次连接重试；
        // 否则会把「不能盖房、方块不挡路」缓存到 DO 回收（#24 F7）
        console.error('build.json', buildPath, e);
        throw e;
      }
    }
    this.map = map; this.mapUrl = meta.mapUrl; this.specialty = meta.specialty; this.slug = slug;
    this.build = spec;
    this.overlay = spec ? blockedCells(spec, this.allBlocks()) : new Set();
  }

  private isSilent(x: number, y: number): boolean {
    const m = this.map; if (!m) return false;
    const i = cellAt(m, x, y + FOOT_DY);
    return i >= 0 && m.silent[i] === 1;
  }

  /** 出生点：入口格里随机一格（没有指定入口就 start，再没有就第一个可走格） */
  private pickSpawn(entry: string | null): { x: number; y: number; d: Dir } {
    const m = this.map!;
    const open = (i: number) => m.blocked[i] !== 1 && !this.overlay.has(i);
    const usable = (cells: number[] | undefined) => (cells ?? []).filter((i) => open(i));
    let cells = entry ? usable(m.entries.get(entry)) : [];
    if (!cells.length) cells = usable(m.entries.get('start'));
    if (!cells.length) {
      const i = m.blocked.findIndex((v, idx) => v === 0 && !this.overlay.has(idx));
      cells = i >= 0 ? [i] : [0];
    }
    const i = cells[Math.floor(Math.random() * cells.length)]!;
    const p = cellCenter(m, i);
    // 脚下中点要落在这一格内：y 取格子中心上方 FOOT_DY 的位置
    return { x: Math.round(p.x), y: Math.round(p.y - FOOT_DY), d: 0 };
  }

  // ───────────── 消息：移动 ─────────────

  private onMove(c: Conn, m: Record<string, unknown>) {
    if (!isDir(m.d) || (m.m !== 0 && m.m !== 1)) return;
    const verdict = validateMove(this.map!, c.mv, m.x, m.y, Date.now(), this.overlay);
    if (!verdict.ok) {
      if (verdict.reason !== 'shape') this.push(c, { k: 'x', x: c.mv.x, y: c.mv.y });
      return;
    }
    const info = c.info;
    info.x = c.mv.x; info.y = c.mv.y; info.d = m.d; info.m = m.m;
    c.ws.serializeAttachment(info);

    // 视口：非法值忽略，沿用原来的
    const zones = zonesOfViewport(m.vp);
    const viewChanged = !!zones && !sameSet(zones, c.zones);
    if (zones && viewChanged) c.zones = zones;
    if (c.zones.size === 0) c.zones = zonesOfViewport(defaultViewport(info.x, info.y)) ?? new Set(); // 醒来后还没有视口
    if (viewChanged || c.visible.size === 0) this.refreshViewer(c);
    this.refreshSubject(c);
    this.applyGroupDelta(this.groups.upsert(info.id, info.x, info.y, info.m === 1, this.isSilent(info.x, info.y)));
  }

  /** 重新计算 c 能看到谁：新进入发 j，离开发 l */
  private refreshViewer(c: Conn) {
    const next = new Set<string>();
    for (const q of this.conns.values()) if (q !== c && c.zones.has(zoneOf(q.info.x, q.info.y))) next.add(q.info.id);
    const { enter, leave } = diffVisible(c.visible, next);
    for (const id of leave) { c.visible.delete(id); this.push(c, { k: 'l', id }); }
    for (const id of enter) {
      const q = this.conns.get(id)!;
      c.visible.add(id);
      this.push(c, this.joinEv(q));
    }
  }

  /** c 的位置变了：通知能看到 c 的人（进入视野发 j，已在视野发 m，离开发 l） */
  private refreshSubject(c: Conn) {
    const z = zoneOf(c.info.x, c.info.y);
    for (const q of this.conns.values()) {
      if (q === c) continue;
      const sees = q.zones.has(z), had = q.visible.has(c.info.id);
      if (sees && had) this.push(q, { k: 'm', id: c.info.id, x: c.info.x, y: c.info.y, d: c.info.d, m: c.info.m });
      else if (sees) { q.visible.add(c.info.id); this.push(q, this.joinEv(c)); }
      else if (had) { q.visible.delete(c.info.id); this.push(q, { k: 'l', id: c.info.id }); }
    }
  }

  private joinEv(q: Conn): Ev {
    const i = q.info;
    return { k: 'j', id: i.id, name: i.name, skin: i.skin, x: i.x, y: i.y, d: i.d, m: i.m };
  }

  // ───────────── 消息：成组、聊天、信令、表情 ─────────────

  private applyGroupDelta(delta: GroupDelta) {
    for (const gid of delta.changed) {
      const ids = this.groups.membersOf(gid);
      const members = ids.map((id) => ({ id, name: this.conns.get(id)?.info.name ?? '' }));
      for (const id of ids) { const c = this.conns.get(id); if (c) this.push(c, { k: 'g', gid, members }); }
    }
    for (const id of delta.left) { const c = this.conns.get(id); if (c) this.push(c, { k: 'g', gid: null, members: [] }); }
  }

  private groupPeers(c: Conn): Conn[] {
    const gid = this.groups.groupOf(c.info.id);
    if (!gid) return [];
    return this.groups.membersOf(gid).map((id) => this.conns.get(id)).filter((x): x is Conn => !!x);
  }

  private onChat(c: Conn, m: Record<string, unknown>) {
    if (typeof m.text !== 'string' || (m.scope !== 'town' && m.scope !== 'group')) return;
    const text = m.text.trim().slice(0, CHAT_MAX);
    if (!text) return;
    if (!c.chatLimit.allow(Date.now())) { this.push(c, { k: 'n', text: '发言太快了，请稍后再试' }); return; }
    const ev: Ev = { k: 'c', id: c.info.id, name: c.info.name, text, scope: m.scope };
    if (m.scope === 'town') { for (const q of this.conns.values()) this.push(q, ev); return; }
    const peers = this.groupPeers(c);
    if (!peers.length) { this.push(c, { k: 'n', text: '你现在不在小组里' }); return; }
    for (const q of peers) this.push(q, ev);
  }

  private onSig(c: Conn, m: Record<string, unknown>) {
    if (typeof m.to !== 'string' || m.to === c.info.id) return;
    if (!c.sigLimit.allow(Date.now())) return;
    let size: number;
    try { size = JSON.stringify(m.data ?? null).length; } catch { return; }
    if (size > SIG_MAX) return;
    const target = this.groupPeers(c).find((q) => q.info.id === m.to); // 只能发给同组的人
    if (target) this.push(target, { k: 's', from: c.info.id, data: m.data });
  }

  private onEmote(c: Conn, m: Record<string, unknown>) {
    if (typeof m.e !== 'string' || !m.e || m.e.length > 16) return;
    if (!c.emoteLimit.allow(Date.now())) return;
    const ev: Ev = { k: 'em', id: c.info.id, e: m.e };
    this.push(c, ev);
    for (const q of this.conns.values()) if (q !== c && q.visible.has(c.info.id)) this.push(q, ev);
  }

  // ───────────── 地块（菜地 / 建房地） ─────────────

  private plotRows(): Map<string, PlotRow> {
    const out = new Map<string, PlotRow>();
    for (const r of this.ctx.storage.sql.exec<PlotRow>('SELECT id, owner, owner_name, crop, planted_at, ready_at FROM plots').toArray()) out.set(r.id, r);
    return out;
  }

  private plotState(id: string, row?: PlotRow | null): PlotState | null {
    const def = this.map?.plots.find((p) => p.id === id);
    if (!def) return null;
    const r = row === undefined ? this.plotRows().get(id) : row;
    return {
      id, x: def.rect.x, y: def.rect.y, w: def.rect.w, h: def.rect.h, kind: def.kind,
      owner: r?.owner ?? null, ownerName: r?.owner_name ?? null, crop: r?.crop ?? null,
      plantedAt: r?.planted_at ?? null, readyAt: r?.ready_at ?? null,
    };
  }

  private allPlots(): PlotState[] {
    const rows = this.plotRows();
    return (this.map?.plots ?? []).map((p) => this.plotState(p.id, rows.get(p.id) ?? null)!);
  }

  /**
   * 后台改了小镇特产后调用：更新本房间缓存的特产（影响收成），不用等 DO 重启。
   * 房间还没加载地图时这里设了也会被下一次 loadMap 用 Directory 的新值覆盖，结果一样。
   */
  async adminSetSpecialty(specialty: string | null): Promise<void> {
    this.specialty = specialty;
  }

  /** 管理员：只读列出这个小镇的地块（含每块地上的方块数）。 */
  async adminListPlots(slug: string): Promise<{ id: string; kind: 'garden' | 'lot'; owner: string | null; ownerName: string | null; crop: string | null; blocks: number }[]> {
    await this.ensureMap(slug);
    const counts = new Map<string, number>();
    for (const r of this.ctx.storage.sql.exec<{ plot_id: string; n: number }>('SELECT plot_id, COUNT(*) AS n FROM lot_blocks GROUP BY plot_id').toArray()) counts.set(String(r.plot_id), Number(r.n));
    const rows = this.plotRows();
    return (this.map?.plots ?? []).filter((p) => p.kind === 'garden' || p.kind === 'lot').map((p) => {
      const r = rows.get(p.id);
      return { id: p.id, kind: p.kind as 'garden' | 'lot', owner: r?.owner ?? null, ownerName: r?.owner_name ?? null, crop: r?.crop ?? null, blocks: counts.get(p.id) ?? 0 };
    });
  }

  /**
   * 管理员：把一块地恢复成无主（作物一起清掉）。只通过 Worker 里要管理员令牌的接口经 RPC 调用，客户端的 WebSocket 碰不到。
   * 地块正在播种 / 收获时返回 busy，不和玩家的操作抢。
   * 地上的方块一并删掉，不退建材（和清作物一样，管理员操作）。
   */
  async adminReleasePlot(slug: string, id: string): Promise<{ ok: true; released: boolean; plot: PlotState } | { ok: false; code: 'not_found' | 'busy' }> {
    await this.ensureMap(slug);
    this.restoreConns(); // 休眠醒来时先把在线的人找回来，下面的广播才发得到
    if (!this.map?.plots.some((p) => p.id === id)) return { ok: false, code: 'not_found' };
    if (this.busyPlots.has(id)) return { ok: false, code: 'busy' };
    const sql = this.ctx.storage.sql;
    let gone: { cell: number }[] = [];
    let released = false;
    this.ctx.storage.transactionSync(() => {
      gone = sql.exec<{ cell: number }>('SELECT cell FROM lot_blocks WHERE plot_id = ? ORDER BY seq DESC', id).toArray();
      sql.exec('DELETE FROM lot_blocks WHERE plot_id = ?', id);
      released = sql.exec('DELETE FROM plots WHERE id = ?', id).rowsWritten > 0;
    });
    this.overlay = this.build ? blockedCells(this.build, this.allBlocks()) : new Set();
    // 从上往下拆（seq 降序）：和玩家逐块拆的顺序一致，3D 里不会先拆下面、上面悬空（#24 F5）
    for (const row of gone) this.broadcastEv({ k: 'bx', plot: id, cell: Number(row.cell) });
    if (released) this.broadcastPlot(id);
    return { ok: true, released, plot: this.plotState(id)! };
  }

  private broadcastPlot(id: string) {
    const plot = this.plotState(id, undefined);
    if (plot) for (const q of this.conns.values()) this.push(q, { k: 'p', plot });
  }

  /** 人是否站在地块附近（防止隔着半个地图操作）：脚下点离地块矩形 ≤ 2 格 */
  private nearPlot(c: Conn, id: string): boolean {
    const def = this.map?.plots.find((p) => p.id === id);
    if (!def) return false;
    const fx = c.info.x, fy = c.info.y + FOOT_DY, r = def.rect, pad = TILE * 2;
    return fx >= r.x - pad && fx <= r.x + r.w + pad && fy >= r.y - pad && fy <= r.y + r.h + pad;
  }

  private async onBuy(c: Conn, m: Record<string, unknown>) {
    const item = m.item;
    const qty = m.qty;
    if (typeof item !== 'string' || stationPrice(item, this.slug) == null
      || typeof qty !== 'number' || !Number.isInteger(qty) || qty < 1 || qty > 99) {
      this.push(c, { k: 'n', text: '购买失败，请稍后再试' });
      return;
    }
    if (!c.plotLimit.allow(Date.now())) { this.push(c, { k: 'n', text: '操作太频繁' }); return; }
    try {
      const bought = await directoryOf(this.env).buyAtStation(c.info.uid, item, qty, this.slug);
      this.push(c, { k: 'bag', inventory: bought.inventory });
      this.push(c, { k: 'n', text: `买了 ${qty} 个${ITEM_NAMES[item] ?? item}，花了 ${bought.coins} 金币` });
    } catch (e) {
      const msg = e instanceof Error ? e.message : '';
      this.push(c, { k: 'n', text: msg.includes('金币不够') ? '金币不够' : '购买失败，请稍后再试' });
    }
  }

  private async onPlot(c: Conn, m: Record<string, unknown>) {
    const op = m.op, id = m.plot;
    if ((op !== 'claim' && op !== 'plant' && op !== 'harvest') || typeof id !== 'string' || id.length > 64) return;
    if (!c.plotLimit.allow(Date.now())) { this.push(c, { k: 'n', text: '操作太频繁' }); return; }
    const def = this.map!.plots.find((p) => p.id === id);
    if (!def) return;
    if (!this.nearPlot(c, id)) { this.push(c, { k: 'n', text: '离这块地太远了' }); return; }
    if (this.busyPlots.has(id)) { this.push(c, { k: 'n', text: '这块地正忙，请稍后再试' }); return; }
    const sql = this.ctx.storage.sql;
    const row = this.plotRows().get(id) ?? null;
    const uid = c.info.uid;

    if (op === 'claim') {
      if (def.kind === 'shop') { this.push(c, { k: 'n', text: '这块地不卖' }); return; }
      if (row?.owner) { this.push(c, { k: 'n', text: '这块地已经有主人了' }); return; }
      if (this.busyUsers.has(uid)) { this.push(c, { k: 'n', text: '正在买地，请稍后再试' }); return; }
      const kind = def.kind;
      const label = kind === 'lot' ? '建房地' : '菜地';
      this.busyPlots.add(id);
      this.busyUsers.add(uid);
      try {
        const owned = sql.exec<{ id: string }>('SELECT id FROM plots WHERE owner = ?', uid).toArray();
        if (owned.some((r) => this.map!.plots.find((p) => p.id === r.id)?.kind === kind)) {
          this.push(c, { k: 'n', text: `每人在这个小镇只能有一块${label}` });
          return;
        }
        // 不给 item、或给 coin，都用金币；作物要带 crop:<id>
        const pay = m.item === undefined || m.item === 'coin' ? 'coin' : typeof m.item === 'string' ? m.item : '';
        const cost = plotCost(kind, pay);
        if (!cost) { this.push(c, { k: 'n', text: '不能用这个付款' }); return; }
        const dir = directoryOf(this.env);
        const ok = await dir.take(uid, cost.item, cost.qty, ledgerReason('buy', this.slug, id));
        if (!ok) { this.push(c, { k: 'n', text: cost.item === 'coin' ? '金币不够' : '作物不够' }); return; }
        try {
          sql.exec(
            `INSERT INTO plots (id, owner, owner_name, crop, planted_at, ready_at) VALUES (?, ?, ?, NULL, NULL, NULL)
             ON CONFLICT(id) DO UPDATE SET owner = excluded.owner, owner_name = excluded.owner_name, crop = NULL, planted_at = NULL, ready_at = NULL`,
            id, uid, c.info.name,
          );
        } catch (e) {
          // 退款也失败时只能记日志（账本里有 buy 那笔扣款，可据此人工补回），不能让它盖掉原来的错误
          await dir.give(uid, cost.item, cost.qty, ledgerReason('buy-refund', this.slug, id))
            .catch((refundErr) => console.error('buy refund failed', this.slug, id, uid, cost.item, cost.qty, refundErr));
          throw e;
        }
        this.broadcastPlot(id);
        this.push(c, { k: 'n', text: `买下了这块${label}` });
      } catch {
        this.push(c, { k: 'n', text: '购买失败，请稍后再试' });
      } finally {
        this.busyPlots.delete(id);
        this.busyUsers.delete(uid);
      }
      return;
    }

    if (def.kind !== 'garden') { this.push(c, { k: 'n', text: def.kind === 'lot' ? '建房地不能种菜' : '这块地不能种东西' }); return; }
    if (!row || row.owner !== uid) { this.push(c, { k: 'n', text: '这不是你的地' }); return; }

    if (op === 'plant') {
      if (row.crop) { this.push(c, { k: 'n', text: '地里已经有作物了' }); return; }
      const item = m.item;
      const crop = typeof item === 'string' ? seedOf(item) : null;
      if (!crop) { this.push(c, { k: 'n', text: '请选择一种种子' }); return; }
      this.busyPlots.add(id);
      try {
        const dir = directoryOf(this.env);
        const ok = await dir.take(uid, `seed:${crop}`, 1, ledgerReason('plant', this.slug, id));
        if (!ok) { this.push(c, { k: 'n', text: '背包里没有这种种子' }); return; }
        const now = Date.now();
        try {
          sql.exec('UPDATE plots SET crop = ?, planted_at = ?, ready_at = ? WHERE id = ? AND owner = ?', crop, now, now + CROPS[crop]!.growMs, id, uid);
        } catch (e) {
          // 写库失败：把种子还回去
          await dir.give(uid, `seed:${crop}`, 1, ledgerReason('plant-refund', this.slug, id))
            .catch((refundErr) => console.error('plant refund failed', this.slug, id, uid, crop, refundErr));
          throw e;
        }
        this.broadcastPlot(id);
      } catch {
        this.push(c, { k: 'n', text: '播种失败，请稍后再试' });
      } finally {
        this.busyPlots.delete(id);
      }
      return;
    }

    // harvest
    if (!row.crop || !row.ready_at) { this.push(c, { k: 'n', text: '地里没有作物' }); return; }
    if (Date.now() < row.ready_at) { this.push(c, { k: 'n', text: '还没成熟' }); return; }
    const crop = CROPS[row.crop];
    if (!crop) return;
    const special = this.specialty === `seed:${crop.id}` || this.specialty === crop.id || this.specialty === `crop:${crop.id}`;
    const qty = special ? crop.specialtyYield : crop.yield;
    this.busyPlots.add(id);
    try {
      // 先清空地块（防止重复收），发放失败再恢复
      sql.exec('UPDATE plots SET crop = NULL, planted_at = NULL, ready_at = NULL WHERE id = ? AND owner = ?', id, uid);
      try {
        await directoryOf(this.env).give(uid, `crop:${crop.id}`, qty, ledgerReason('harvest', this.slug, id));
      } catch (e) {
        sql.exec('UPDATE plots SET crop = ?, planted_at = ?, ready_at = ? WHERE id = ? AND owner = ?', row.crop, row.planted_at, row.ready_at, id, uid);
        throw e;
      }
      this.broadcastPlot(id);
      this.push(c, { k: 'n', text: `收获了 ${crop.emoji} ${crop.name} × ${qty}` });
    } catch {
      this.push(c, { k: 'n', text: '收获失败，请稍后再试' });
    } finally {
      this.busyPlots.delete(id);
    }
  }

  // ───────────── 盖房 / 拆房 ─────────────

  private allBlocks(): BuildBlock[] {
    const asRot = (n: number): 0 | 1 | 2 | 3 => (n === 1 || n === 2 || n === 3 ? n : 0);
    return this.ctx.storage.sql.exec<{ plot_id: string; cell: number; kind: string; color: number; rot: number; style: number; seq: number }>(
      'SELECT plot_id, cell, kind, color, rot, style, seq FROM lot_blocks ORDER BY seq ASC, plot_id ASC, cell ASC',
    ).toArray().map((r) => ({
      plot: String(r.plot_id), cell: Number(r.cell), kind: String(r.kind), color: Number(r.color),
      rot: asRot(Number(r.rot)), style: Number(r.style), seq: Number(r.seq),
    }));
  }

  /** 盖 / 拆扣退了建材：把新背包推给本人（盖房面板的存量靠它更新，#27 L2）。读不到就算了，下次 bag 事件会补上。 */
  private async pushBag(c: Conn, uid: string): Promise<void> {
    try {
      const inventory = await directoryOf(this.env).inventory(uid);
      this.push(c, { k: 'bag', inventory });
    } catch (e) {
      console.error('bag after build failed', this.slug, uid, e);
    }
  }

  /** 下一个方块序号：持久计数器，和现存最大 seq 取大者再加一，单调递增、不复用。 */
  private nextSeq(): number {
    const sql = this.ctx.storage.sql;
    const max = Number(sql.exec<{ m: number }>('SELECT COALESCE(MAX(seq), 0) AS m FROM lot_blocks').toArray()[0]?.m ?? 0);
    const last = Number(sql.exec<{ v: number }>("SELECT v FROM build_meta WHERE k = 'seq'").toArray()[0]?.v ?? 0);
    const seq = Math.max(max, last) + 1;
    sql.exec("INSERT INTO build_meta (k, v) VALUES ('seq', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", seq);
    return seq;
  }

  private broadcastEv(ev: Ev) {
    for (const q of this.conns.values()) this.push(q, ev);
  }

  /** 放下方块后，把正站在新挡路格里的人推到最近的可走格。 */
  private shoveOff(cells: readonly number[]) {
    const m = this.map;
    if (!m || cells.length === 0) return;
    const bad = new Set(cells);
    for (const c of this.conns.values()) {
      const foot = cellAt(m, c.info.x, c.info.y + FOOT_DY);
      if (!bad.has(foot)) continue;
      const dest = nearestOpenCell(m, this.overlay, foot);
      if (dest < 0) continue;
      const p = cellCenter(m, dest);
      const x = Math.round(p.x), y = Math.round(p.y - FOOT_DY);
      c.mv.x = x; c.mv.y = y; c.mv.t = Date.now();
      c.info.x = x; c.info.y = y;
      c.ws.serializeAttachment(c.info);
      this.push(c, { k: 'x', x, y });
      this.refreshSubject(c);
      this.applyGroupDelta(this.groups.upsert(c.info.id, x, y, c.info.m === 1, this.isSilent(x, y)));
    }
  }

  private refreshOverlay(shove: boolean) {
    const prev = this.overlay;
    this.overlay = this.build ? blockedCells(this.build, this.allBlocks()) : new Set();
    if (!shove) return;
    const added: number[] = [];
    for (const i of this.overlay) if (!prev.has(i)) added.push(i);
    this.shoveOff(added);
  }

  private async onBuild(c: Conn, m: Record<string, unknown>) {
    const op = m.op, id = m.plot;
    if ((op !== 'place' && op !== 'erase') || typeof id !== 'string' || id.length === 0 || id.length > 64) return;
    if (!c.plotLimit.allow(Date.now())) { this.push(c, { k: 'n', text: '操作太频繁' }); return; }
    if (!this.build) { this.push(c, { k: 'n', text: '这个小镇还不能盖房' }); return; }
    const def = this.map!.plots.find((p) => p.id === id);
    if (!def || def.kind !== 'lot') { this.push(c, { k: 'n', text: '这块地不能盖房' }); return; }
    if (typeof m.cell !== 'number' || !Number.isInteger(m.cell)) {
      this.push(c, { k: 'n', text: op === 'erase' ? '这里没有方块' : '这里放不了' });
      return;
    }
    if (!this.nearPlot(c, id)) { this.push(c, { k: 'n', text: '离这块地太远了' }); return; }
    if (this.busyPlots.has(id)) { this.push(c, { k: 'n', text: '这块地正忙，请稍后再试' }); return; }
    const cell = m.cell;
    const uid = c.info.uid;
    const owner = this.plotRows().get(id)?.owner ?? null;
    const req = { uid, plot: id, cell, kind: m.kind, rot: m.rot, style: m.style };
    this.busyPlots.add(id);
    try {
      if (op === 'place') await this.placeBlock(c, id, uid, req, owner);
      else await this.eraseBlock(c, id, uid, req, owner);
    } finally {
      this.busyPlots.delete(id);
    }
  }

  private async placeBlock(c: Conn, id: string, uid: string, req: { uid: string; plot: string; cell: number; kind?: unknown; rot?: unknown; style?: unknown }, owner: string | null) {
    const decision = checkPlace(this.build, this.allBlocks(), req, owner);
    if (!decision.ok) { this.push(c, { k: 'n', text: decision.text }); return; }
    const cost = BUILD_COST[decision.kind] ?? {};
    const dir = directoryOf(this.env);
    let paid = false;
    try {
      paid = await dir.takeItems(uid, cost, ledgerReason('build', this.slug, id));
    } catch (e) {
      console.error('build take failed', this.slug, id, uid, e);
      this.push(c, { k: 'n', text: '放不了，请稍后再试' });
      return;
    }
    if (!paid) { this.push(c, { k: 'n', text: '建材不够' }); return; }
    const refund = () => dir.giveItems(uid, cost, ledgerReason('build-refund', this.slug, id))
      .catch((refundErr) => console.error('build refund failed', this.slug, id, uid, refundErr));
    // 扣建材要跨 DO，中间别人可能在别的地上放了同一格。写之前再查一次；写失败才退建材。
    let block: BuildBlock;
    try {
      const again = checkPlace(this.build, this.allBlocks(), req, owner);
      if (!again.ok) {
        await refund();
        this.push(c, { k: 'n', text: again.text });
        return;
      }
      const seq = this.nextSeq();
      this.ctx.storage.sql.exec(
        `INSERT INTO lot_blocks (plot_id, cell, kind, color, rot, style, seq) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        again.plot, again.cell, again.kind, again.color, again.rot, again.style, seq,
      );
      block = {
        plot: again.plot, cell: again.cell, kind: again.kind, color: again.color, rot: again.rot, style: again.style, seq,
      };
    } catch (e) {
      await refund();
      console.error('build insert failed', this.slug, id, uid, e);
      this.push(c, { k: 'n', text: '放不了，请稍后再试' });
      return;
    }
    this.broadcastEv({ k: 'bd', block });
    this.refreshOverlay(true);
    await this.pushBag(c, uid);
  }

  private async eraseBlock(c: Conn, id: string, uid: string, req: { uid: string; plot: string; cell: number }, owner: string | null) {
    const decision = checkErase(this.build, this.allBlocks(), req, owner);
    if (!decision.ok) { this.push(c, { k: 'n', text: decision.text }); return; }
    const block = decision.block;
    const sql = this.ctx.storage.sql;
    const wrote = sql.exec('DELETE FROM lot_blocks WHERE plot_id = ? AND cell = ?', block.plot, block.cell).rowsWritten;
    if (wrote !== 1) { this.push(c, { k: 'n', text: '这里没有方块' }); return; }
    const back = refundOf(block.kind);
    try {
      if (Object.keys(back).length > 0) {
        await directoryOf(this.env).giveItems(uid, back, ledgerReason('unbuild', this.slug, id));
      }
    } catch (e) {
      try {
        sql.exec(
          `INSERT INTO lot_blocks (plot_id, cell, kind, color, rot, style, seq) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          block.plot, block.cell, block.kind, block.color, block.rot, block.style, block.seq,
        );
        // 等退款的这段时间里进来的人，欢迎包里没有这块；补发一次（已有的客户端收到同样的块不会变）（#24 F6）
        this.broadcastEv({ k: 'bd', block });
      } catch (restoreErr) {
        console.error('unbuild restore failed', this.slug, id, uid, restoreErr);
      }
      console.error('unbuild refund failed', this.slug, id, uid, e);
      this.push(c, { k: 'n', text: '拆不了，请稍后再试' });
      return;
    }
    this.broadcastEv({ k: 'bx', plot: block.plot, cell: block.cell });
    this.refreshOverlay(false);
    await this.pushBag(c, uid);
  }

  // ───────────── 合批发送 ─────────────

  /** 把事件放进连接的待发队列；只在有事件时才设定时器，队列空了不设（便于休眠） */
  private push(c: Conn, ev: Ev) {
    c.queue.push(ev);
    if (!c.timer) c.timer = setTimeout(() => this.flush(c), BATCH_MS);
  }

  private flush(c: Conn) {
    c.timer = null;
    if (!c.queue.length) return;
    const e = c.queue; c.queue = [];
    try { c.ws.send(JSON.stringify({ t: 'b', e } satisfies ServerMsg)); } catch { /* 连接已断，close 回调会清理 */ }
  }
}

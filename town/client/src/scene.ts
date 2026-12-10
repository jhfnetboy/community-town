// Phaser 场景：地图、角色、地块、本地移动与寻路。
// 思路参考设计文档第 6 节；代码为自写，不含 WorkAdventure 代码。
import Phaser from 'phaser';
import {
  FOOT_DY, MOVE_SEND_MS, SPEED_PX_S,
  type ClientMsg, type Dir, type Ev, type PlayerInfo, type PlotState, type Viewport,
} from '../../shared/protocol';
import { cellAt, cellCenter, flatLayers, isBlocked, parseTmj, type ParsedMap, type Tmj, type TmjLayer } from '../../shared/tmj';
import { CROPS, stageOf } from '../../shared/items';
import { resolveExit, type ExitTarget } from '../../shared/exits';
import { findPath } from './path';
import { skinHex, skinUrl } from './skins';

export interface SceneHost {
  send(m: ClientMsg): void;
  exit(t: ExitTarget): void;
  openPlot(p: PlotState): void;
  /** 站在可操作地块内（2 格以内）时提示；离开传 null */
  plotHint(p: PlotState | null): void;
  /** 每帧告诉宿主：提示气泡应该放在屏幕上哪一点（自己头顶），没有提示时不调用 */
  hintAt(x: number, y: number): void;
  typing(): boolean;
  notice(text: string): void;
  focusChat(): void;
  ready(): void;
}

export interface TownInit { slug: string; mapUrl: string; you: PlayerInfo; spawn: { x: number; y: number; d: Dir }; plots: PlotState[] }

const DEPTH_ABOVE = 20000, DEPTH_CHAR = 10000, DEPTH_PLOT = 5000;
const WALK_SPEED = SPEED_PX_S * 0.9;
const PLOT_REACH = 64; // 后端约定：2 格以内才能操作

interface SkinInfo { key: string; fw: number; fh: number; scale: number }

// ───────────── 角色 ─────────────
class Avatar {
  c: Phaser.GameObjects.Container;
  x: number; y: number; d: Dir; m: 0 | 1;
  private ph: Phaser.GameObjects.Arc | null;
  private sprite: Phaser.GameObjects.Sprite | null = null;
  private label: Phaser.GameObjects.Text;
  private emote: Phaser.GameObjects.Text | null = null;
  private emoteTimer: Phaser.Time.TimerEvent | null = null;
  private skin: SkinInfo | null = null;
  private labelY = FOOT_DY - 36;
  /** 头顶（名字上方）相对脚底的偏移 */
  get headDY(): number { return this.labelY - 16; }
  // 远端插值
  private fx: number; private fy: number; private tx: number; private ty: number; private t0 = 0; private lastUpd = 0;
  dead = false;

  constructor(private scene: Phaser.Scene, public info: PlayerInfo, x: number, y: number, d: Dir, m: 0 | 1, self: boolean) {
    this.x = this.fx = this.tx = x; this.y = this.fy = this.ty = y; this.d = d; this.m = m;
    this.ph = scene.add.circle(0, FOOT_DY - 12, 12, skinHex(info.skin), 1).setStrokeStyle(2, 0xffffff, 0.9);
    this.label = scene.add.text(0, this.labelY, info.name, {
      fontSize: '12px', color: self ? '#ffe08a' : '#ffffff', stroke: '#3a2a1a', strokeThickness: 3, fontFamily: 'sans-serif',
    }).setOrigin(0.5, 1).setResolution(2);
    this.c = scene.add.container(x, y, [this.ph, this.label]);
    this.c.setDepth(DEPTH_CHAR + y);
  }

  applySkin(s: SkinInfo | null): void {
    if (this.dead || !s) return;
    this.skin = s;
    this.sprite = this.scene.add.sprite(0, FOOT_DY, s.key, 0).setOrigin(0.5, 1).setScale(s.scale);
    this.c.addAt(this.sprite, 0);
    this.ph?.destroy(); this.ph = null;
    this.labelY = FOOT_DY - s.fh * s.scale - 2;
    this.label.setY(this.labelY);
    this.emote?.setY(this.labelY - 14);
  }

  setTarget(x: number, y: number, d: Dir, m: 0 | 1, now: number): void {
    this.fx = this.x; this.fy = this.y; this.tx = x; this.ty = y; this.t0 = now; this.lastUpd = now;
    this.d = d; this.m = m;
    if (Math.hypot(x - this.x, y - this.y) > 220) { this.fx = x; this.fy = y; }
  }
  place(x: number, y: number): void {
    this.x = this.fx = this.tx = x; this.y = this.fy = this.ty = y;
    this.c.setPosition(x, y).setDepth(DEPTH_CHAR + y);
  }

  /** remote=true 时按 200ms 插值移动 */
  tick(now: number, remote: boolean): void {
    if (remote) {
      const k = Math.min(1, (now - this.t0) / 200);
      this.x = this.fx + (this.tx - this.fx) * k;
      this.y = this.fy + (this.ty - this.fy) * k;
      if (this.m && now - this.lastUpd > 600) this.m = 0; // 太久没更新当作停下
      this.c.setPosition(this.x, this.y).setDepth(DEPTH_CHAR + this.y);
    } else this.c.setPosition(this.x, this.y).setDepth(DEPTH_CHAR + this.y);
    const col = this.m ? Math.floor(now / 130) % 4 : 0;
    if (this.sprite) this.sprite.setFrame(this.d * 4 + col);
    else if (this.ph) this.ph.setY(FOOT_DY - 12 + (this.m ? Math.sin(now / 80) * 2 : 0));
  }

  showEmote(e: string): void {
    this.emote?.destroy(); this.emoteTimer?.remove();
    this.emote = this.scene.add.text(0, this.labelY - 14, e, { fontSize: '24px' }).setOrigin(0.5, 1).setResolution(2);
    this.c.add(this.emote);
    this.emoteTimer = this.scene.time.delayedCall(2000, () => { this.emote?.destroy(); this.emote = null; });
  }

  destroy(): void { this.dead = true; this.emoteTimer?.remove(); this.c.destroy(); }
}

// ───────────── 地块 ─────────────
class PlotView {
  g: Phaser.GameObjects.Graphics;
  name: Phaser.GameObjects.Text;
  crop: Phaser.GameObjects.Text | null = null;
  glow: Phaser.GameObjects.Graphics | null = null;
  tween: Phaser.Tweens.Tween | null = null;
  stage = -2;

  constructor(private scene: Phaser.Scene, public state: PlotState, private isMine: (p: PlotState) => boolean) {
    this.g = scene.add.graphics().setDepth(DEPTH_PLOT);
    this.name = scene.add.text(state.x + 4, state.y + 2, '', { fontSize: '11px', color: '#fff', stroke: '#3a2a1a', strokeThickness: 3 })
      .setDepth(DEPTH_PLOT + 1).setResolution(2);
    this.update(state);
  }

  private stageNow(s: PlotState): number {
    return s.crop && s.plantedAt != null && s.readyAt != null ? stageOf(s.plantedAt, s.readyAt, Date.now()) : -1;
  }

  update(s: PlotState): void {
    this.state = s;
    const mine = this.isMine(s);
    const col = s.kind === 'shop' ? 0x5aa0e0 : mine ? 0x3fae5a : s.owner ? 0xe0a040 : 0xffffff;
    this.g.clear();
    this.g.fillStyle(col, 0.1).fillRoundedRect(s.x, s.y, s.w, s.h, 6);
    this.g.lineStyle(2, col, 0.55).strokeRoundedRect(s.x, s.y, s.w, s.h, 6);
    this.name.setText(s.kind === 'shop' ? '商店' : s.owner ? (mine ? '我的菜地' : (s.ownerName ?? '')) : '无主');
    this.stage = -2;
    this.refreshStage();
  }

  refreshStage(): void {
    const s = this.state, st = this.stageNow(s);
    if (st === this.stage) return;
    this.stage = st;
    this.crop?.destroy(); this.crop = null;
    this.tween?.stop(); this.tween = null;
    this.glow?.destroy(); this.glow = null;
    if (st < 0) return;
    const cx = s.x + s.w / 2, cy = s.y + s.h / 2;
    const emoji = st === 0 ? '🌱' : st < 3 ? '🌿' : (CROPS[s.crop ?? '']?.emoji ?? '🌾');
    this.crop = this.scene.add.text(cx, cy, emoji, { fontSize: st === 2 ? '32px' : '28px' }).setOrigin(0.5).setDepth(DEPTH_PLOT + 2).setResolution(2);
    if (st === 3) {
      this.glow = this.scene.add.graphics().setDepth(DEPTH_PLOT + 1);
      this.glow.fillStyle(0xfff2a0, 0.6).fillCircle(cx, cy, 22);
      this.tween = this.scene.tweens.add({ targets: this.glow, alpha: { from: 0.25, to: 0.9 }, yoyo: true, repeat: -1, duration: 900 });
    }
  }

  contains(px: number, py: number, margin = 0): boolean {
    const s = this.state;
    return px >= s.x - margin && px < s.x + s.w + margin && py >= s.y - margin && py < s.y + s.h + margin;
  }

  destroy(): void { this.tween?.stop(); this.g.destroy(); this.name.destroy(); this.crop?.destroy(); this.glow?.destroy(); }
}

// ───────────── 世界 ─────────────
interface AnimGroup { frames: { gid: number; dur: number }[]; total: number; cur: number; tiles: Phaser.Tilemaps.Tile[] }
interface World {
  slug: string; mapUrl: string; parsed: ParsedMap; map: Phaser.Tilemaps.Tilemap; tmjKey: string;
  layers: Phaser.Tilemaps.TilemapLayer[]; anims: AnimGroup[];
  me: Avatar; youId: string; others: Map<string, Avatar>; plots: Map<string, PlotView>;
  graceUntil: number; frozen: boolean;
}

export class TownScene extends Phaser.Scene {
  private host!: SceneHost;
  private world: World | null = null;
  private loadGen = 0;
  private pendingEvs: Ev[] = [];
  private imgPromises = new Map<string, Promise<boolean>>();
  private skinPromises = new Map<string, Promise<SkinInfo | null>>();
  private keys!: { up: Phaser.Input.Keyboard.Key; down: Phaser.Input.Keyboard.Key; left: Phaser.Input.Keyboard.Key; right: Phaser.Input.Keyboard.Key; w: Phaser.Input.Keyboard.Key; a: Phaser.Input.Keyboard.Key; s: Phaser.Input.Keyboard.Key; d: Phaser.Input.Keyboard.Key };
  private path: { x: number; y: number }[] = [];
  private stuck = 0;
  private zoomLevel = 1.5;
  private pinchDist = 0;
  private pinchUntil = 0;
  private lastSent = { x: -1, y: -1, d: -1 as number, m: -1 as number, at: 0 };
  private vpDirtyAt = 0;
  private lastStageAt = 0;
  private hintPlot: string | null = null;
  private lastHintAt = 0;

  constructor() {
    super('town');
    // 只读的测试钩子：自动化测试用来读当前位置、小镇和视野里的人，不改变任何状态。
    (window as unknown as { __town?: unknown }).__town = {
      state: () => this.world && {
        slug: this.world.slug, zoom: this.zoomLevel, me: { x: this.world.me.x, y: this.world.me.y },
        others: [...this.world.others.values()].map((a) => ({ id: a.info.id, name: a.info.name, x: a.x, y: a.y })),
      },
      toScreen: (x: number, y: number) => { const c = this.cameras.main; return { x: (x - c.worldView.x) * c.zoom, y: (y - c.worldView.y) * c.zoom }; },
    };
  }

  create(): void {
    this.host = this.registry.get('host') as SceneHost;
    const kb = this.input.keyboard;
    if (kb) {
      kb.disableGlobalCapture(); // 否则空格、方向键进不了聊天框
      const K = Phaser.Input.Keyboard.KeyCodes;
      this.keys = {
        up: kb.addKey(K.UP, false), down: kb.addKey(K.DOWN, false), left: kb.addKey(K.LEFT, false), right: kb.addKey(K.RIGHT, false),
        w: kb.addKey(K.W, false), a: kb.addKey(K.A, false), s: kb.addKey(K.S, false), d: kb.addKey(K.D, false),
      };
      kb.on('keydown-SPACE', () => { if (!this.host.typing()) this.interact(); });
      kb.on('keydown-ENTER', () => { if (!this.host.typing()) this.host.focusChat(); });
    }
    this.zoomLevel = this.scale.width < 700 ? 1 : 1.5;
    this.cameras.main.setBackgroundColor('#efe6d6').setZoom(this.zoomLevel);
    this.input.on('wheel', (_p: unknown, _o: unknown, _dx: number, dy: number) => this.zoomBy(dy > 0 ? 0.9 : 1.1));
    // 双指缩放：两根手指都按下时，按两指距离的变化缩放；松手前的这次点击不算走路
    this.input.addPointer(1);
    this.input.on('pointermove', () => {
      const a = this.input.pointer1, b = this.input.pointer2;
      if (!a.isDown || !b.isDown) { this.pinchDist = 0; return; }
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (this.pinchDist > 0 && d > 0) this.zoomBy(d / this.pinchDist);
      this.pinchDist = d;
      this.pinchUntil = this.time.now + 300;
    });
    this.scale.on('resize', () => { this.vpDirtyAt = this.time.now; });
    this.input.on('pointerup', (p: Phaser.Input.Pointer) => this.onClick(p));
    this.host.ready();
  }

  // ───── 资源加载 ─────
  private loadImage(key: string, url: string): Promise<boolean> {
    if (this.textures.exists(key)) return Promise.resolve(true);
    const pending = this.imgPromises.get(key);
    if (pending) return pending;
    const p = new Promise<boolean>((resolve) => {
      const ok = (k: string) => { if (k === key) { off(); resolve(true); } };
      const bad = (f: { key: string }) => { if (f.key === key) { off(); this.imgPromises.delete(key); resolve(false); } };
      const off = () => { this.load.off('filecomplete', ok); this.load.off('loaderror', bad); };
      this.load.on('filecomplete', ok);
      this.load.on('loaderror', bad);
      this.load.image(key, url);
      if (!this.load.isLoading()) this.load.start();
    });
    this.imgPromises.set(key, p);
    return p;
  }

  private loadSkin(name: string): Promise<SkinInfo | null> {
    let p = this.skinPromises.get(name);
    if (!p) {
      const key = `skin:${name}`;
      p = this.loadImage(key, skinUrl(name)).then((ok) => {
        if (!ok) return null;
        const tex = this.textures.get(key);
        const src = tex.getSourceImage() as HTMLImageElement;
        const fw = Math.floor(src.width / 4), fh = Math.floor(src.height / 4);
        if (fw < 4 || fh < 4) return null;
        for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) tex.add(r * 4 + c, 0, c * fw, r * fh, fw, fh);
        return { key, fw, fh, scale: Math.max(1, Math.round(32 / fh)) };
      });
      this.skinPromises.set(name, p);
    }
    return p;
  }

  private makeAvatar(info: PlayerInfo, x: number, y: number, d: Dir, m: 0 | 1, self: boolean): Avatar {
    const a = new Avatar(this, info, x, y, d, m, self);
    void this.loadSkin(info.skin).then((s) => a.applySkin(s));
    return a;
  }

  // ───── 世界生命周期 ─────
  clearWorld(): void {
    this.loadGen++;
    const w = this.world;
    this.world = null;
    this.pendingEvs = [];
    this.path = [];
    this.hintPlot = null;
    if (!w) return;
    this.cameras.main.stopFollow();
    w.me.destroy();
    for (const a of w.others.values()) a.destroy();
    for (const p of w.plots.values()) p.destroy();
    for (const l of w.layers) l.destroy();
    w.map.destroy();
    this.cache.tilemap.remove(w.tmjKey);
  }

  async loadTown(init: TownInit): Promise<void> {
    if (this.world && this.world.mapUrl === init.mapUrl) { this.softReset(init); return; }
    this.clearWorld();
    const gen = this.loadGen;
    let json: Tmj, parsed: ParsedMap;
    try {
      const r = await fetch(init.mapUrl);
      if (!r.ok) throw new Error(String(r.status));
      json = (await r.json()) as Tmj;
      parsed = parseTmj(json);
    } catch (e) { this.host.notice(`地图加载失败：${e instanceof Error ? e.message : String(e)}`); return; }
    if (gen !== this.loadGen) return;

    const base = new URL(init.mapUrl, location.href);
    const sets = json.tilesets.map((ts) => ({ ts, name: String(ts.name ?? ''), url: typeof ts.image === 'string' ? new URL(ts.image, base).href : '' }));
    if (sets.some((s) => !s.url)) { this.host.notice('地图使用了外部图块集，暂不支持'); return; }
    const oks = await Promise.all(sets.map((s) => this.loadImage(`ts:${s.url}`, s.url)));
    if (gen !== this.loadGen) return;
    if (oks.some((x) => !x)) { this.host.notice('图块集图片加载失败'); return; }

    const tmjKey = `tmj:${init.mapUrl}`;
    if (this.cache.tilemap.exists(tmjKey)) this.cache.tilemap.remove(tmjKey);
    this.cache.tilemap.add(tmjKey, { format: Phaser.Tilemaps.Formats.TILED_JSON, data: json });
    const map = this.make.tilemap({ key: tmjKey });
    const tilesets: Phaser.Tilemaps.Tileset[] = [];
    for (const s of sets) {
      const num = (k: string, d: number) => (typeof s.ts[k] === 'number' ? (s.ts[k] as number) : d);
      const t = map.addTilesetImage(s.name, `ts:${s.url}`, num('tilewidth', parsed.tile), num('tileheight', parsed.tile), num('margin', 0), num('spacing', 0), s.ts.firstgid);
      if (t) tilesets.push(t);
    }

    // 图层：floorLayer 之前的在角色下面，之后的在上面；隐藏层与标记层（入口/出口/静音）不画
    const flat = flatLayers(json.layers);
    const tileLayers = flat.filter((l) => l.type === 'tilelayer');
    let below = tileLayers.length;
    { let n = 0; for (const l of flat) { if (l.name === 'floorLayer') { below = n; break; } if (l.type === 'tilelayer') n++; } }
    const layers: Phaser.Tilemaps.TilemapLayer[] = [];
    const animDefs = this.collectAnims(json);
    const groups = new Map<number, AnimGroup>();
    tileLayers.forEach((tl: TmjLayer, i) => {
      const p = Object.fromEntries((tl.properties ?? []).map((x) => [x.name, x.value]));
      if (tl.visible === false || tl.name === 'start' || p.startLayer === true || p.exitUrl || p.silent === true) return;
      const layer = map.createLayer(i, tilesets, 0, 0);
      if (!layer) return;
      layer.setDepth(i < below ? i : DEPTH_ABOVE + i);
      const op = (tl as unknown as { opacity?: number }).opacity;
      if (typeof op === 'number') layer.setAlpha(op);
      layers.push(layer);
      if (animDefs.size) layer.forEachTile((t) => {
        const def = animDefs.get(t.index);
        if (!def) return;
        let g = groups.get(t.index);
        if (!g) { g = { ...def, cur: 0, tiles: [] }; groups.set(t.index, g); }
        g.tiles.push(t);
      });
    });

    const me = this.makeAvatar(init.you, init.spawn.x, init.spawn.y, init.spawn.d, 0, true);
    const plots = new Map<string, PlotView>();
    const world: World = {
      slug: init.slug, mapUrl: init.mapUrl, parsed, map, tmjKey, layers, anims: [...groups.values()],
      me, youId: init.you.id, others: new Map(), plots, graceUntil: this.time.now + 1000, frozen: false,
    };
    this.world = world;
    for (const p of init.plots) plots.set(p.id, new PlotView(this, p, (s) => s.owner === world.youId));
    const cam = this.cameras.main;
    cam.setBounds(0, 0, parsed.cols * parsed.tile, parsed.rows * parsed.tile);
    cam.setZoom(this.zoomLevel);
    cam.startFollow(me.c, true, 0.2, 0.2);
    cam.roundPixels = true;
    const q = this.pendingEvs; this.pendingEvs = [];
    this.applyEvents(q);
    this.sendState(true);
  }

  /** gid → 动画帧（Tiled 的 tiles[].animation，tileid 是相对 firstgid 的编号） */
  private collectAnims(json: Tmj): Map<number, { frames: { gid: number; dur: number }[]; total: number }> {
    const out = new Map<number, { frames: { gid: number; dur: number }[]; total: number }>();
    for (const ts of json.tilesets) {
      const tiles = (ts.tiles ?? []) as unknown as { id: number; animation?: { tileid: number; duration: number }[] }[];
      for (const t of tiles) {
        if (!t.animation?.length) continue;
        const frames = t.animation.map((f) => ({ gid: ts.firstgid + f.tileid, dur: Math.max(16, f.duration) }));
        out.set(ts.firstgid + t.id, { frames, total: frames.reduce((a, f) => a + f.dur, 0) });
      }
    }
    return out;
  }

  /** 重连后同一张地图：只重置人和地块，不重载地图 */
  private softReset(init: TownInit): void {
    const w = this.world!;
    for (const a of w.others.values()) a.destroy();
    w.others.clear();
    for (const p of w.plots.values()) p.destroy();
    w.plots.clear();
    for (const p of init.plots) w.plots.set(p.id, new PlotView(this, p, (s) => s.owner === w.youId));
    w.me.place(init.spawn.x, init.spawn.y);
    w.me.d = init.spawn.d; w.me.m = 0;
    this.path = [];
    w.frozen = false;
    w.graceUntil = this.time.now + 1000;
    this.sendState(true);
  }

  // ───── 服务端事件 ─────
  applyEvents(evs: Ev[]): void {
    const w = this.world;
    if (!w) { this.pendingEvs.push(...evs); return; }
    const now = this.time.now;
    for (const e of evs) {
      switch (e.k) {
        case 'j': {
          if (e.id === w.youId) break;
          w.others.get(e.id)?.destroy();
          w.others.set(e.id, this.makeAvatar({ id: e.id, name: e.name, skin: e.skin }, e.x, e.y, e.d, e.m, false));
          break;
        }
        case 'm': w.others.get(e.id)?.setTarget(e.x, e.y, e.d, e.m, now); break;
        case 'l': w.others.get(e.id)?.destroy(); w.others.delete(e.id); break;
        case 'x':
          w.me.place(e.x, e.y); this.path = []; this.sendState(true); break;
        case 'em': (e.id === w.youId ? w.me : w.others.get(e.id))?.showEmote(e.e); break;
        case 'p': {
          const v = w.plots.get(e.plot.id);
          if (v) v.update(e.plot); else w.plots.set(e.plot.id, new PlotView(this, e.plot, (s) => s.owner === w.youId));
          this.lastHintAt = 0;
          break;
        }
        default: break; // g / c / s / n 由 app 处理
      }
    }
  }

  showMyEmote(e: string): void { this.world?.me.showEmote(e); }
  get plots(): PlotState[] { return this.world ? [...this.world.plots.values()].map((p) => p.state) : []; }

  /** 2 格以内的 garden 地块（脚下点到矩形的距离） */
  plotNearMe(): PlotState | null {
    const w = this.world;
    if (!w) return null;
    const fx = w.me.x, fy = w.me.y + FOOT_DY;
    let best: PlotState | null = null, bd = Infinity;
    for (const v of w.plots.values()) {
      if (v.state.kind !== 'garden') continue;
      const s = v.state;
      const dx = Math.max(s.x - fx, 0, fx - (s.x + s.w)), dy = Math.max(s.y - fy, 0, fy - (s.y + s.h));
      const dist = Math.hypot(dx, dy);
      if (dist <= PLOT_REACH && dist < bd) { bd = dist; best = s; }
    }
    return best;
  }
  interact(): void { const p = this.plotNearMe(); if (p) this.host.openPlot(p); }

  // ───── 输入 ─────
  /** 缩放：factor>1 放大。范围 0.5–3 倍。 */
  zoomBy(factor: number): void {
    const z = Phaser.Math.Clamp(this.zoomLevel * factor, 0.5, 3);
    if (z === this.zoomLevel) return;
    this.zoomLevel = z;
    this.cameras.main.setZoom(z);
    this.vpDirtyAt = this.time.now;
  }

  private onClick(p: Phaser.Input.Pointer): void {
    const w = this.world;
    if (!w || w.frozen || this.host.typing()) return;
    if (this.time.now < this.pinchUntil || this.input.pointer1.isDown && this.input.pointer2.isDown) return;
    if (p.getDuration() > 400 || Math.hypot(p.x - p.downX, p.y - p.downY) > 10) return;
    const wp = this.cameras.main.getWorldPoint(p.x, p.y);
    // 点到附近的地块 → 弹面板
    for (const v of w.plots.values()) {
      if (v.state.kind === 'garden' && v.contains(wp.x, wp.y)) {
        const near = this.plotNearMe();
        if (near && near.id === v.state.id) { this.host.openPlot(near); return; }
      }
    }
    const m = w.parsed;
    let target = cellAt(m, wp.x, wp.y);
    if (target < 0) return;
    if (m.blocked[target] === 1) { // 点在障碍上：找最近的可走格
      const c0 = target % m.cols, r0 = Math.floor(target / m.cols);
      let best = -1, bd = Infinity;
      for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) {
        const c = c0 + dc, r = r0 + dr;
        if (c < 0 || r < 0 || c >= m.cols || r >= m.rows) continue;
        const i = r * m.cols + c;
        if (m.blocked[i] === 1) continue;
        const d = dc * dc + dr * dr;
        if (d < bd) { bd = d; best = i; }
      }
      if (best < 0) return;
      target = best;
    }
    const from = cellAt(m, w.me.x, w.me.y + FOOT_DY);
    const cells = findPath(m, from, target);
    if (!cells) return;
    this.path = cells.slice(1).map((i) => { const c = cellCenter(m, i); return { x: c.x, y: c.y - FOOT_DY }; });
    this.stuck = 0;
    const mk = this.add.circle(wp.x, wp.y, 8, 0xffffff, 0.6).setDepth(DEPTH_PLOT);
    this.tweens.add({ targets: mk, alpha: 0, scale: 2, duration: 450, onComplete: () => mk.destroy() });
  }

  // ───── 每帧 ─────
  update(time: number, delta: number): void {
    const w = this.world;
    if (!w) return;
    const dt = Math.min(delta, 100) / 1000;
    this.tickTiles(w, time);
    this.tickLocal(w, dt, time);
    w.me.tick(time, false);
    for (const a of w.others.values()) a.tick(time, true);
    if (time - this.lastStageAt > 1000) { this.lastStageAt = time; for (const p of w.plots.values()) p.refreshStage(); }
    if (time - this.lastHintAt > 250) {
      this.lastHintAt = time;
      const p = this.plotNearMe();
      const id = p ? `${p.id}:${p.owner}:${p.crop}:${p.readyAt}` : null;
      if (id !== this.hintPlot) { this.hintPlot = id; this.host.plotHint(p); }
    }
    if (this.hintPlot) {
      const c = this.cameras.main, r = this.game.canvas.getBoundingClientRect();
      const k = r.width / Math.max(1, this.scale.width);
      this.host.hintAt(r.left + (w.me.x - c.worldView.x) * c.zoom * k, r.top + (w.me.y + w.me.headDY - c.worldView.y) * c.zoom * k);
    }
    // 缩放 / 窗口变化后补发一次视口
    if (this.vpDirtyAt && time - this.vpDirtyAt > 300) { this.vpDirtyAt = 0; this.sendState(true); }
    // 站着不动每 5 秒发一次，让服务端休眠醒来后视野能恢复
    if (time - this.lastSent.at > 5000) this.sendState(true);
  }

  private tickTiles(w: World, time: number): void {
    for (const g of w.anims) {
      let t = time % g.total, i = 0;
      while (i < g.frames.length - 1 && t >= g.frames[i]!.dur) { t -= g.frames[i]!.dur; i++; }
      if (i === g.cur) continue;
      g.cur = i;
      const gid = g.frames[i]!.gid;
      for (const tile of g.tiles) tile.index = gid;
    }
  }

  private blockedAt(m: ParsedMap, x: number, y: number): boolean {
    const fy = y + FOOT_DY;
    return isBlocked(m, x, fy) || isBlocked(m, x - 6, fy) || isBlocked(m, x + 6, fy);
  }

  private tickLocal(w: World, dt: number, time: number): void {
    const me = w.me, m = w.parsed;
    if (w.frozen) return;
    let vx = 0, vy = 0;
    if (!this.host.typing() && this.keys) {
      const k = this.keys;
      if (k.left.isDown || k.a.isDown) vx -= 1;
      if (k.right.isDown || k.d.isDown) vx += 1;
      if (k.up.isDown || k.w.isDown) vy -= 1;
      if (k.down.isDown || k.s.isDown) vy += 1;
    }
    const step = WALK_SPEED * dt;
    if (vx || vy) {
      this.path = [];
      if (vx && vy) { vx *= Math.SQRT1_2; vy *= Math.SQRT1_2; }
    } else if (this.path.length) {
      const wp = this.path[0]!;
      const dx = wp.x - me.x, dy = wp.y - me.y, dist = Math.hypot(dx, dy);
      if (dist <= step) { if (!this.blockedAt(m, wp.x, wp.y)) { me.x = wp.x; me.y = wp.y; } this.path.shift(); this.afterMove(w, time, true); return; }
      vx = dx / dist; vy = dy / dist;
    }
    let moved = false;
    if (vx || vy) {
      const nx = me.x + vx * step, ny = me.y + vy * step;
      if (!this.blockedAt(m, nx, me.y)) { me.x = nx; moved = true; }
      if (!this.blockedAt(m, me.x, ny)) { me.y = ny; moved = true; }
      if (Math.abs(vx) > Math.abs(vy)) me.d = vx < 0 ? 1 : 2; else if (vy) me.d = vy < 0 ? 3 : 0;
      if (this.path.length) { this.stuck = moved ? 0 : this.stuck + dt; if (this.stuck > 0.4) this.path = []; }
    }
    this.afterMove(w, time, moved);
  }

  private afterMove(w: World, time: number, moved: boolean): void {
    const me = w.me;
    me.m = moved || this.path.length ? 1 : 0;
    this.sendIfNeeded(w, time, false);
    if (moved && time > w.graceUntil) {
      const url = w.parsed.exits.get(cellAt(w.parsed, me.x, me.y + FOOT_DY));
      if (url) {
        const t = resolveExit(url);
        if (t) { w.frozen = true; this.path = []; this.host.exit(t); }
      }
    }
  }

  /** 视口：以自己为中心、相机看得到的范围（再放宽 25%）。不直接用 worldView：刚进图时相机还没跟上，worldView 在地图左上角。 */
  private viewport(): Viewport {
    const c = this.cameras.main, me = this.world?.me;
    if (!me) { const v = c.worldView; return [Math.round(v.x), Math.round(v.y), Math.round(v.right), Math.round(v.bottom)]; }
    const hw = (c.width / c.zoom) * 0.625, hh = (c.height / c.zoom) * 0.625;
    return [Math.round(me.x - hw), Math.round(me.y - hh), Math.round(me.x + hw), Math.round(me.y + hh)];
  }

  private sendIfNeeded(w: World, time: number, force: boolean): void {
    const me = w.me, ls = this.lastSent;
    const changed = me.d !== ls.d || me.m !== ls.m;
    if (force || (changed && time - ls.at >= 50) || (me.m === 1 && time - ls.at >= MOVE_SEND_MS)) this.sendState(false);
  }

  /** 发一条 mv（当前位置 + 最新视口） */
  sendState(_force: boolean): void {
    const w = this.world;
    if (!w) return;
    const me = w.me;
    const x = Math.round(me.x), y = Math.round(me.y);
    this.host.send({ t: 'mv', x, y, d: me.d, m: me.m, vp: this.viewport() });
    this.lastSent = { x, y, d: me.d, m: me.m, at: this.time.now };
  }
}

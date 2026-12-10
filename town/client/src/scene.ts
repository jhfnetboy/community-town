// Phaser 场景：地图、角色、地块、本地移动与寻路。
// 思路参考设计文档第 6 节；代码为自写，不含 WorkAdventure 代码。
import Phaser from 'phaser';
import {
  FOOT_DY, MOVE_SEND_MS, SPEED_PX_S,
  type ClientMsg, type Dir, type Ev, type PlayerInfo, type PlotState, type Viewport,
} from '../../shared/protocol';
import type { BuildBlock, BuildSpec } from '../../shared/build';
import { cellAt, cellCenter, flatLayers, isBlocked, parseTmj, type ParsedMap, type Tmj, type TmjLayer } from '../../shared/tmj';
import { CROPS, stageOf } from '../../shared/items';
import { resolveExit, type ExitTarget } from '../../shared/exits';
import { findPath } from './path';
import { blockedByBuild, buildSpecUrl, eraseFrom, mergeBlocked, parseBuildSpec, placeEdit, placeInto, syncTable, type LiveEdit } from './buildlogic';
import { skinHex, skinUrl } from './skins';
import type { LiveLayer } from './live/layer';
import { PlotOverlay } from './live/plots';
import { plotLabel } from './plotlabel';
import { t } from './i18n';
import { LC_SIZE, faceToWorld, pxToWorld, screenDirToPx, worldToCell } from './live/mapping';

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
  /** 地图加载后告诉宿主：这个小镇有没有 3D 视图（tmj 的 liveView 属性，没有传 null） */
  liveAvailable(url: string | null): void;
  /** 方块表或 build.json 变了：刷新盖房面板和地块上的房子图标已经在场景里做完 */
  blocksChanged(): void;
}

export interface TownInit { slug: string; mapUrl: string; you: PlayerInfo; spawn: { x: number; y: number; d: Dir }; plots: PlotState[]; blocks?: BuildBlock[] }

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
  house: Phaser.GameObjects.Text | null = null;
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
    const col = s.kind === 'shop' ? 0x5aa0e0 : s.kind === 'lot' ? 0xb08ee0 : mine ? 0x3fae5a : s.owner ? 0xe0a040 : 0xffffff;
    this.g.clear();
    this.g.fillStyle(col, 0.1).fillRoundedRect(s.x, s.y, s.w, s.h, 6);
    this.g.lineStyle(2, col, 0.55).strokeRoundedRect(s.x, s.y, s.w, s.h, 6);
    this.name.setText(plotLabel(s, mine));
    this.house?.setPosition(s.x + s.w / 2, s.y + s.h / 2);
    this.stage = -2;
    this.refreshStage();
  }

  /** 这块地上有玩家方块时画一个房子。2D 底图不会重烤，新房子只在这里露出来。 */
  setHouse(on: boolean): void {
    if (!on) { this.house?.destroy(); this.house = null; return; }
    const s = this.state;
    if (!this.house) this.house = this.scene.add.text(s.x + s.w / 2, s.y + s.h / 2, '\u{1F3E0}', { fontSize: '28px' }).setOrigin(0.5).setDepth(DEPTH_PLOT + 2).setResolution(2);
    else this.house.setPosition(s.x + s.w / 2, s.y + s.h / 2);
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

  destroy(): void { this.tween?.stop(); this.g.destroy(); this.name.destroy(); this.crop?.destroy(); this.house?.destroy(); this.glow?.destroy(); }
}

// ───────────── 世界 ─────────────
interface AnimGroup { frames: { gid: number; dur: number }[]; total: number; cur: number; tiles: Phaser.Tilemaps.Tile[] }
interface World {
  slug: string; mapUrl: string; parsed: ParsedMap; map: Phaser.Tilemaps.Tilemap; tmjKey: string;
  layers: Phaser.Tilemaps.TilemapLayer[]; anims: AnimGroup[];
  me: Avatar; youId: string; others: Map<string, Avatar>; plots: Map<string, PlotView>;
  graceUntil: number; frozen: boolean;
  /** 烘焙底图的 blocked，盖房叠加每次从这里重算 */
  baseBlocked: Uint8Array;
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
  // 3D 视图（Little City）。有它时 Phaser 画布被盖住，画面由它负责；位置、移动、碰撞、联网仍是本场景的 2D 逻辑。
  private live: LiveLayer | null = null;
  private plotOverlay: PlotOverlay | null = null;
  private liveIds = new Set<string>();
  private pings: { pos: [number, number, number]; t0: number }[] = [];
  /** 自己最近一次移动的 2D 方向（单位向量），3D 下用来选行走图的朝向 */
  private meFace: [number, number] | null = null;
  /** 玩家方块。3D 还没挂上时编辑先留在 editQueue，挂上后整表重放。 */
  private buildBlocks = new Map<number, BuildBlock>();
  private editQueue: LiveEdit[] = [];
  private buildSpec: BuildSpec | null = null;

  constructor() {
    super('town');
    // 只读的测试钩子：自动化测试用来读当前位置、小镇和视野里的人，不改变任何状态。
    (window as unknown as { __town?: unknown }).__town = {
      state: () => this.world && {
        slug: this.world.slug, zoom: this.zoomLevel, me: { x: this.world.me.x, y: this.world.me.y },
        mode: this.live ? '3d' : '2d', live: this.live ? this.live.handle.getCamera() : null, fps: this.live?.lastFps ?? null,
        others: [...this.world.others.values()].map((a) => ({ id: a.info.id, name: a.info.name, x: a.x, y: a.y })),
      },
      toScreen: (x: number, y: number) => {
        // 3D 下：(x, y) 当作地面上的 2D 像素坐标，换成 3D 画布上的屏幕位置
        if (this.live) {
          const p = pxToWorld(this.live.data, x, y);
          if (!p) return { x: -9999, y: -9999 };
          const s = this.live.handle.worldToScreen(p), r = this.live.canvas.getBoundingClientRect();
          return { x: r.left + s[0], y: r.top + s[1] };
        }
        const c = this.cameras.main; return { x: (x - c.worldView.x) * c.zoom, y: (y - c.worldView.y) * c.zoom }; },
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
    this.buildBlocks = new Map();
    this.editQueue = [];
    this.buildSpec = null;
    this.live?.handle.clearActors();
    this.liveIds.clear();
    this.pings = [];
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
    } catch (e) { this.host.notice(t('scene.mapFail', { msg: e instanceof Error ? e.message : String(e) })); return; }
    if (gen !== this.loadGen) return;
    const lv = parsed.props.liveView;
    this.host.liveAvailable(typeof lv === 'string' && lv ? new URL(lv, location.href).pathname : null);

    const base = new URL(init.mapUrl, location.href);
    const sets = json.tilesets.map((ts) => ({ ts, name: String(ts.name ?? ''), url: typeof ts.image === 'string' ? new URL(ts.image, base).href : '' }));
    if (sets.some((s) => !s.url)) { this.host.notice(t('scene.extTiles')); return; }
    const oks = await Promise.all(sets.map((s) => this.loadImage(`ts:${s.url}`, s.url)));
    if (gen !== this.loadGen) return;
    if (oks.some((x) => !x)) { this.host.notice(t('scene.tilesFail')); return; }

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
      baseBlocked: parsed.blocked.slice(),
    };
    this.world = world;
    for (const p of init.plots) plots.set(p.id, new PlotView(this, p, (s) => s.owner === world.youId));
    this.commitBlocks(syncTable(this.buildBlocks, init.blocks ?? []));
    void this.loadBuildSpec(init.mapUrl, gen);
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
    this.commitBlocks(syncTable(this.buildBlocks, init.blocks ?? []));
    void this.loadBuildSpec(init.mapUrl, this.loadGen);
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
        case 'em': (e.id === w.youId ? w.me : w.others.get(e.id))?.showEmote(e.e); this.live?.handle.emote(e.id, e.e); break;
        case 'p': {
          const v = w.plots.get(e.plot.id);
          if (v) v.update(e.plot); else w.plots.set(e.plot.id, new PlotView(this, e.plot, (s) => s.owner === w.youId));
          this.refreshHouses();
          this.lastHintAt = 0;
          break;
        }
        case 'bd': this.commitBlocks(placeInto(this.buildBlocks, e.block)); break;
        case 'bx': this.commitBlocks(eraseFrom(this.buildBlocks, e.cell)); break;
        default: break; // g / c / s / n 由 app 处理
      }
    }
  }

  showMyEmote(e: string): void { this.world?.me.showEmote(e); if (this.world) this.live?.handle.emote(this.world.youId, e); }
  get plots(): PlotState[] { return this.world ? [...this.world.plots.values()].map((p) => p.state) : []; }

  /** 2 格以内可交互（菜地/建房地）的地块（脚下点到矩形的距离） */
  plotNearMe(): PlotState | null {
    const w = this.world;
    if (!w) return null;
    const fx = w.me.x, fy = w.me.y + FOOT_DY;
    let best: PlotState | null = null, bd = Infinity;
    for (const v of w.plots.values()) {
      if (v.state.kind === 'shop') continue;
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
    if (this.live) { this.live.zoomBy(factor); this.vpDirtyAt = this.time.now; return; }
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
    if (this.live) return; // 3D 下 Phaser 画布被盖住，点击由 liveClick 处理
    const wp = this.cameras.main.getWorldPoint(p.x, p.y);
    if (!this.clickGround(w, wp.x, wp.y)) return;
    const mk = this.add.circle(wp.x, wp.y, 8, 0xffffff, 0.6).setDepth(DEPTH_PLOT);
    this.tweens.add({ targets: mk, alpha: 0, scale: 2, duration: 450, onComplete: () => mk.destroy() });
  }

  /** 点地面（2D 像素坐标）：点到可操作地块弹面板，否则寻路走过去。返回是否接受了这次点击（用来决定要不要画点击标记）。 */
  private clickGround(w: World, x: number, y: number): boolean {
    // 点到附近的地块 → 弹面板
    for (const v of w.plots.values()) {
      if (v.state.kind !== 'shop' && v.contains(x, y)) {
        const near = this.plotNearMe();
        if (near && near.id === v.state.id) { this.host.openPlot(near); return false; }
      }
    }
    const m = w.parsed;
    let target = cellAt(m, x, y);
    if (target < 0) return false;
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
      if (best < 0) return false;
      target = best;
    }
    const from = cellAt(m, w.me.x, w.me.y + FOOT_DY);
    const cells = findPath(m, from, target);
    if (!cells) return false;
    this.path = cells.slice(1).map((i) => { const c = cellCenter(m, i); return { x: c.x, y: c.y - FOOT_DY }; });
    this.stuck = 0;
    return true;
  }

  // ───── 3D 视图 ─────
  /** 接上（或拆掉）3D 层。拆掉前宿主应先调 setLive(null) 再销毁层。 */
  setLive(l: LiveLayer | null): void {
    if (this.live === l) return;
    this.live?.handle.setDecorator(null);
    this.live?.handle.clearActors();
    this.live = l;
    this.liveIds.clear();
    this.pings = [];
    this.plotOverlay = l ? new PlotOverlay(l.data) : null;
    // 3D 时不再渲染 Phaser 的画面（省 GPU）；回到 2D 时恢复
    this.cameras.main.visible = !l;
    if (l) l.handle.setDecorator((ctx, w2s, now) => this.drawLive(ctx, w2s, now));
    // 新画布是烘焙小镇。整张方块表重放一次，丢掉还没播的增量（结果一样，也不会对空世界先拆）。
    if (l) {
      this.editQueue = [...this.buildBlocks.values()].sort((a, b) => a.seq - b.seq).map(placeEdit);
      this.flushEdits();
    }
    this.vpDirtyAt = this.time.now;
  }

  /** 本镇拉到了 build.json 才能盖。某一块地没有列时，面板里再说明。 */
  lotBuildable(_plotId: string): boolean { return this.buildSpec !== null; }
  lotCols(plotId: string): [number, number, number][] | null { return this.buildSpec?.lots[plotId]?.cols ?? null; }
  blocksOf(plotId: string): BuildBlock[] {
    return [...this.buildBlocks.values()].filter((b) => b.plot === plotId).sort((a, c) => a.seq - c.seq);
  }

  private commitBlocks(next: { table: Map<number, BuildBlock>; edits: LiveEdit[] }): void {
    this.buildBlocks = next.table;
    this.editQueue.push(...next.edits);
    this.applyBlocked();
    this.refreshHouses();
    this.flushEdits();
    this.host.blocksChanged();
  }

  private flushEdits(): void {
    const h = this.live?.handle;
    if (!h || this.editQueue.length === 0) return;
    h.applyEdits(this.editQueue);
    this.editQueue = [];
  }

  private applyBlocked(): void {
    const w = this.world;
    if (!w) return;
    const extra = this.buildSpec ? blockedByBuild(this.buildSpec, this.buildBlocks.values()) : [];
    w.parsed.blocked = mergeBlocked(w.baseBlocked, extra);
  }

  private refreshHouses(): void {
    const w = this.world;
    if (!w) return;
    const built = new Set<string>();
    for (const b of this.buildBlocks.values()) built.add(b.plot);
    for (const [id, v] of w.plots) v.setHouse(built.has(id));
  }

  private async loadBuildSpec(mapUrl: string, gen: number): Promise<void> {
    let spec: BuildSpec | null = null;
    try {
      const r = await fetch(buildSpecUrl(mapUrl, location.href));
      if (r.ok) spec = parseBuildSpec(await r.json());
    } catch { spec = null; }
    if (gen !== this.loadGen || this.world?.mapUrl !== mapUrl) return;
    this.buildSpec = spec;
    this.applyBlocked();
    this.host.blocksChanged();
  }

  /** 3D 画布上的点击：屏幕点 → 地面 → 最近的 2D 格子，然后走原来的点地面逻辑（地块面板、寻路） */
  liveClick(sx: number, sy: number): void {
    const w = this.world, L = this.live;
    if (!w || !L || w.frozen || this.host.typing()) return;
    const g = L.handle.groundAt(sx, sy);
    if (!g) return;
    const i = worldToCell(L.data, g, 2.5);
    if (i < 0) return;
    const d = L.data;
    const px = ((i % d.cols) + 0.5) * d.tile, py = (Math.floor(i / d.cols) + 0.5) * d.tile;
    if (this.clickGround(w, px, py)) this.pings.push({ pos: g, t0: performance.now() });
  }

  /** 每帧把 2D 位置换成世界坐标交给 3D 层，相机跟着自己 */
  private liveSync(w: World, dt: number): void {
    const L = this.live!, h = L.handle, d = L.data;
    const seen = new Set<string>();
    const put = (a: Avatar, self: boolean, face: [number, number]): void => {
      seen.add(a.info.id);
      const pos = pxToWorld(d, a.x, a.y + FOOT_DY);
      if (!pos) return; // 这里没有 3D 数据（海里、图外）：留在上一个位置
      h.setActor(a.info.id, { name: a.info.name, skin: a.info.skin, self, pos, face, moving: a.m === 1 });
    };
    put(w.me, true, this.meFace ?? faceToWorld(w.me.d));
    for (const a of w.others.values()) put(a, false, faceToWorld(a.d));
    for (const id of this.liveIds) if (!seen.has(id)) h.removeActor(id);
    this.liveIds = seen;
    h.follow(w.youId);
    L.frame(dt);
  }

  private drawLive(ctx: CanvasRenderingContext2D, w2s: (p: [number, number, number]) => [number, number], now: number): void {
    const w = this.world;
    if (!w || !this.plotOverlay) return;
    this.plotOverlay.draw(ctx, w2s, [...w.plots.values()].map((p) => p.state), w.youId, now);
    // 点击标记：地面上一个扩散的圈
    const t = performance.now();
    this.pings = this.pings.filter((p) => t - p.t0 < 450);
    for (const p of this.pings) {
      const k = (t - p.t0) / 450, [x, y] = w2s(p.pos);
      ctx.strokeStyle = `rgba(255,255,255,${0.8 * (1 - k)})`; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.ellipse(x, y, 8 + 22 * k, (8 + 22 * k) * 0.55, 0, 0, Math.PI * 2); ctx.stroke();
    }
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
    if (this.live) this.liveSync(w, dt);
    if (time - this.lastStageAt > 1000) { this.lastStageAt = time; for (const p of w.plots.values()) p.refreshStage(); }
    if (time - this.lastHintAt > 250) {
      this.lastHintAt = time;
      const p = this.plotNearMe();
      const id = p ? `${p.id}:${p.owner}:${p.crop}:${p.readyAt}` : null;
      if (id !== this.hintPlot) { this.hintPlot = id; this.host.plotHint(p); }
    }
    if (this.hintPlot && this.live) {
      const hs = this.live.handle.headScreen(w.youId), r = this.live.canvas.getBoundingClientRect();
      if (hs) this.host.hintAt(r.left + hs[0], r.top + hs[1]);
    } else if (this.hintPlot) {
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
    let unit = false; // 3D 下方向已经是单位向量，不再对斜向做缩放
    if (this.live && (vx || vy)) {
      // 方向键相对屏幕：屏幕方向 → 世界方向 → 2D 像素方向（相机转过之后「上」仍是屏幕上方）
      [vx, vy] = screenDirToPx(this.live.data, me.x, me.y + FOOT_DY, this.live.yaw, vx, vy);
      unit = true;
    }
    if (vx || vy) {
      this.path = [];
      if (vx && vy && !unit) { vx *= Math.SQRT1_2; vy *= Math.SQRT1_2; }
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
      const l = Math.hypot(vx, vy);
      if (l > 0) this.meFace = [vx / l, vy / l];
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
    if (this.live) {
      // 3D：按相机能看到的地面范围估一个以自己为中心的方形（再放宽 25%），转到任何角度都够用
      const cam = this.live.handle.getCamera(), cv = this.live.canvas;
      const halfH = LC_SIZE / 2 / cam.zoom, halfW = halfH * (cv.clientWidth / Math.max(1, cv.clientHeight));
      const r = Math.min(1200, (this.live.data.image / LC_SIZE) * 1.25 * Math.hypot(halfW, halfH / Math.max(0.17, Math.sin((cam.pitch * Math.PI) / 180))));
      return [Math.round(me.x - r), Math.round(me.y - r), Math.round(me.x + r), Math.round(me.y + r)];
    }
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

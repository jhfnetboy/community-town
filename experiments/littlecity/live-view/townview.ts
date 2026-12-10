// 小城镇的 3D 实时视图适配层（Little City，MIT，github.com/yaoderek/littlecity.io）。
// 用小镇分享码在 canvas 上搭出会动的小镇（烟、鸟、水、光、风），对外只给一个很小的接口：
// 相机、世界坐标 ↔ 屏幕坐标、屏幕射线对地面求交、人物（billboard 精灵 + 头顶名字 + 表情）。
// 服务器、碰撞、地块、门全都不在这里：人的位置由前端用 live.json 的 cells 换算成世界坐标后传进来。
//
// 构建：build-live.sh（vite 库模式，@ 别名指向 Little City 的 src），产物 web/live/townview.js。
// 注意：这里只引用 Little City 的渲染、生活、世界模块，不引用任何编辑器 UI、论坛、统计（posthog）代码。
import { createLife } from '@/life/runtime';
import { createSignals } from '@/life/signals';
import { applyCalendar } from '@/life/season';
import { createTownView } from '@/render/index';
import { resolveDressing, resolveShape } from '@/resolve/index';
import { decodeTown } from '@/world/save';
import { terrainOf } from '@/terrain/terrain';
import { islandOf } from '@/terrain/land';
import { columnIndex, CELL_H, SEA_Y, SIZE_X, SIZE_Z } from '@/core/grid';
import type { Edit } from '@/core/world';
import { applyEdits as applyTownEdits } from '@/world/world';

export type Vec3 = [number, number, number];
export interface Pose { yaw: number; pitch: number; zoom: number; target: Vec3 }

export interface ActorOpts {
  name?: string;
  skin?: string;
  self?: boolean;
  /** 脚底的世界坐标（x、z 是 Little City 格子单位，y 是高度 = 层数 * CELL_H） */
  pos?: Vec3;
  /** 朝向：世界地面上的单位向量 [x, z]（z 小 = 北）。渲染时按相机转到屏幕方向，选行走图的行 */
  face?: [number, number];
  moving?: boolean;
}

export interface MountOpts {
  /** 小镇分享码（live.json 的 code） */
  code: string;
  pose?: Partial<Pose>;
  pixelRatio?: number;
}

/** 回调：在小人下面、3D 画面上面画东西（地块）。ctx 的坐标是 CSS 像素；w2s 是 worldToScreen。 */
export type Decorator = (ctx: CanvasRenderingContext2D, w2s: (p: Vec3) => [number, number], now: number) => void;

export interface LiveHandle {
  resize(w: number, h: number): void;
  getCamera(): Pose;
  setCamera(p: Partial<Pose>): void;
  zoomBy(f: number): void;
  worldToScreen(p: Vec3): [number, number];
  /** 屏幕点（CSS 像素，相对 canvas 左上角）对地面求交，没打到地面返回 null */
  groundAt(x: number, y: number): Vec3 | null;
  /** 世界 (x,z) 处的地面顶面高度（世界单位） */
  groundY(x: number, z: number): number;
  setActor(id: string, o: ActorOpts): void;
  removeActor(id: string): void;
  clearActors(): void;
  emote(id: string, text: string, ms?: number): void;
  /** 人物头顶（名字上方）的屏幕位置，相对 canvas */
  headScreen(id: string): [number, number] | null;
  /** 相机目标缓动跟随某个人物；null 取消 */
  follow(id: string | null): void;
  setDecorator(fn: Decorator | null): void;
  /** 推进 dt 秒并画一帧 */
  tick(dt: number): void;
  /**
   * 在已经解码的世界上放/拆方块。canApply 不通过的跳过，不重新 decodeTown。
   * 返回实际应用的条数。没有一条通过时不重算形状。
   */
  applyEdits(edits: readonly Edit[]): number;
  readonly started: boolean;
  stats(): { frames: number; actors: number };
  destroy(): void;
}

interface Skin { img: HTMLImageElement | null; fw: number; fh: number; ok: boolean }
interface Actor extends ActorOpts { id: string; emoteText: string; emoteUntil: number; sx: number; sy: number; hx: number; hy: number }

const skins = new Map<string, Skin>();
function skinOf(name: string): Skin {
  let s = skins.get(name);
  if (!s) {
    const sk: Skin = { img: null, fw: 0, fh: 0, ok: false };
    const img = new Image();
    img.onload = () => { sk.fw = Math.floor(img.width / 4); sk.fh = Math.floor(img.height / 4); sk.ok = sk.fw >= 4 && sk.fh >= 4; };
    img.src = `/skins/${encodeURIComponent(name)}.png`;
    sk.img = img;
    skins.set(name, sk);
    s = sk;
  }
  return s;
}
const hue = (name: string): number => { let x = 0; for (let i = 0; i < name.length; i++) x = (x * 31 + name.charCodeAt(i)) >>> 0; return x % 360; };

export function mount(canvas: HTMLCanvasElement, opts: MountOpts): LiveHandle {
  const r = decodeTown(opts.code);
  if (!r.ok) throw new Error(r.reason);
  let world = r.world;
  const terrain = islandOf(world, terrainOf(world));

  // 画人物和头顶字的叠加层：同一个父元素里，盖在 3D canvas 上面，不接收鼠标
  const overlay = document.createElement('canvas');
  overlay.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none';
  canvas.parentElement?.appendChild(overlay);
  const octx = overlay.getContext('2d')!;

  const view = createTownView(canvas, { pixelRatio: opts.pixelRatio ?? Math.min(window.devicePixelRatio || 1, 2) });
  let W = Math.max(1, canvas.clientWidth), H = Math.max(1, canvas.clientHeight);
  const fit = (): void => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    overlay.width = Math.round(W * dpr); overlay.height = Math.round(H * dpr);
    octx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  view.resize(W, H); fit();

  const signals = createSignals(world.seed);
  const life = createLife(view.stage, signals);
  const shape = resolveShape(world, terrain);
  const dressing = resolveDressing(shape);
  view.setTown(shape, dressing, { spread: false });
  life.sync({ shape, dressing });
  signals.hold('day');
  applyCalendar(signals, 'summer', 'clear', true);
  view.setCamera({ yaw: 0, pitch: 60, zoom: 2, target: [24, 0, 24], ...(opts.pose ?? {}) } as Partial<Pose>);

  const actors = new Map<string, Actor>();
  let following: string | null = null;
  let deco: Decorator | null = null;
  let frames = 0, now = 0, dead = false;

  /** 世界 (x,z) 处地面顶面高度（世界单位）。海面按海平面算。 */
  const groundY = (x: number, z: number): number => {
    const cx = Math.floor(x), cz = Math.floor(z);
    if (cx < 0 || cz < 0 || cx >= SIZE_X || cz >= SIZE_Z) return SEA_Y;
    return Math.max(SEA_Y, (terrain.height[columnIndex(cx, cz)] ?? 0) * CELL_H);
  };

  const w2s = (p: Vec3): [number, number] => view.worldToScreen(p as never);

  const groundAt = (x: number, y: number): Vec3 | null => {
    const ray = view.screenToRay(x, y);
    const [ox, oy, oz] = ray.origin as unknown as Vec3, [dx, dy, dz] = ray.dir as unknown as Vec3;
    // 沿射线一步一步走，第一次落到地面顶面以下就是交点；再用二分把落点收紧。
    const STEP = 0.05;
    let prev = 60;
    for (let t = 60; t < 400; t += STEP) {
      const px = ox + dx * t, py = oy + dy * t, pz = oz + dz * t;
      if (py <= groundY(px, pz)) {
        let lo = prev, hi = t;
        for (let i = 0; i < 12; i++) {
          const mid = (lo + hi) / 2;
          if (oy + dy * mid <= groundY(ox + dx * mid, oz + dz * mid)) hi = mid; else lo = mid;
        }
        const gx = ox + dx * hi, gz = oz + dz * hi;
        if (gx < -2 || gz < -2 || gx > SIZE_X + 2 || gz > SIZE_Z + 2) return null;
        return [gx, groundY(gx, gz), gz];
      }
      prev = t;
    }
    return null;
  };

  /** 当前相机下一个人物的屏幕尺寸（像素）：世界里约 1.3 格高，竖着被俯角压扁一部分，不让它小到看不见 */
  const spriteH = (): number => {
    const cam = view.getCamera();
    const ppu = (H * cam.zoom) / SIZE_Z; // 每世界单位的屏幕像素
    const cp = Math.cos((cam.pitch * Math.PI) / 180);
    // 放得再大也不超过 72 像素：像素风小人放太大会糊成一团
    return Math.min(72, Math.max(30, ppu * 1.3 * (0.35 + 0.65 * cp)));
  };

  /** 朝向（世界地面向量）→ 行走图的行（0 下 1 左 2 右 3 上）：先转到屏幕方向 */
  const rowOf = (face: [number, number], yawDeg: number): number => {
    const yaw = (yawDeg * Math.PI) / 180, sy = Math.sin(yaw), cy = Math.cos(yaw);
    const right = face[0] * cy - face[1] * sy;        // 屏幕右方向 = [cy, -sy]
    const up = -face[0] * sy - face[1] * cy;          // 屏幕上方向（地面上）= [-sy, -cy]
    if (Math.abs(right) > Math.abs(up)) return right < 0 ? 1 : 2;
    return up > 0 ? 3 : 0;
  };

  const drawActors = (): void => {
    const cam = view.getCamera();
    const sh = spriteH();
    const list = [...actors.values()].filter((a) => a.pos);
    for (const a of list) { const p = w2s(a.pos!); a.sx = p[0]; a.sy = p[1]; }
    list.sort((a, b) => a.sy - b.sy);
    for (const a of list) {
      const sk = skinOf(a.skin ?? 'default');
      let w = sh * 0.75, top = a.sy - sh;
      if (sk.ok && sk.img) {
        const row = rowOf(a.face ?? [0, 1], cam.yaw);
        const col = a.moving ? Math.floor(now / 130) % 4 : 0;
        w = sh * (sk.fw / sk.fh);
        octx.imageSmoothingEnabled = sk.fh > 64;
        // 脚下一圈淡影，让人贴在地上
        octx.fillStyle = 'rgba(40,30,20,.22)';
        octx.beginPath(); octx.ellipse(a.sx, a.sy, w * 0.38, sh * 0.1, 0, 0, Math.PI * 2); octx.fill();
        octx.drawImage(sk.img, col * sk.fw, row * sk.fh, sk.fw, sk.fh, a.sx - w / 2, top, w, sh);
      } else {
        // 皮肤没加载好：彩色小圆当占位
        octx.fillStyle = `hsl(${hue(a.skin ?? a.id)} 65% 60%)`;
        octx.strokeStyle = 'rgba(255,255,255,.9)'; octx.lineWidth = 2;
        octx.beginPath(); octx.arc(a.sx, a.sy - sh * 0.35, sh * 0.3, 0, Math.PI * 2); octx.fill(); octx.stroke();
      }
      a.hx = a.sx; a.hy = top - 2;
    }
    octx.textAlign = 'center'; octx.textBaseline = 'alphabetic';
    octx.font = '12px sans-serif'; octx.lineJoin = 'round';
    for (const a of list) {
      if (a.name) {
        octx.lineWidth = 3; octx.strokeStyle = '#3a2a1a'; octx.fillStyle = a.self ? '#ffe08a' : '#ffffff';
        octx.strokeText(a.name, a.hx, a.hy); octx.fillText(a.name, a.hx, a.hy);
        a.hy -= 14;
      }
      if (a.emoteText && now < a.emoteUntil) {
        octx.font = '24px sans-serif'; octx.fillText(a.emoteText, a.hx, a.hy - 2); octx.font = '12px sans-serif';
        a.hy -= 26;
      }
    }
  };

  const handle: LiveHandle = {
    resize(w, h) { W = Math.max(1, w); H = Math.max(1, h); view.resize(W, H); fit(); },
    getCamera: () => { const c = view.getCamera(); return { yaw: c.yaw, pitch: c.pitch, zoom: c.zoom, target: [...c.target] as Vec3 }; },
    setCamera: (p) => view.setCamera(p as never),
    zoomBy: (f) => view.zoomBy(f),
    worldToScreen: w2s,
    groundAt,
    groundY,
    setActor(id, o) {
      let a = actors.get(id);
      if (!a) { a = { id, emoteText: '', emoteUntil: 0, sx: 0, sy: 0, hx: 0, hy: 0 }; actors.set(id, a); }
      Object.assign(a, o);
      if (o.skin) skinOf(o.skin);
    },
    removeActor(id) { actors.delete(id); if (following === id) following = null; },
    clearActors() { actors.clear(); following = null; },
    emote(id, text, ms = 2000) { const a = actors.get(id); if (a) { a.emoteText = text; a.emoteUntil = now + ms; } },
    headScreen(id) { const a = actors.get(id); return a && a.pos ? [a.hx, a.hy] : null; },
    follow(id) { following = id; },
    setDecorator(fn) { deco = fn; },
    tick(dt) {
      if (dead) return;
      dt = Math.min(Math.max(dt, 0), 0.1);
      now += dt * 1000;
      const f = following ? actors.get(following) : null;
      if (f?.pos) {
        // 相机目标缓动到被跟随者脚下：帧率无关的指数逼近
        const cam = view.getCamera();
        const k = 1 - Math.exp(-8 * dt);
        const t = cam.target;
        view.setCamera({ target: [t[0] + (f.pos[0] - t[0]) * k, t[1] + (f.pos[1] / CELL_H - t[1]) * k, t[2] + (f.pos[2] - t[2]) * k] } as never);
      }
      life.update(signals.advance(dt));
      view.render(signals);
      octx.clearRect(0, 0, W, H);
      deco?.(octx, w2s, now);
      drawActors();
      frames++;
    },
    applyEdits(edits) {
      if (dead || edits.length === 0) return 0;
      const applied = applyTownEdits(world, terrain, edits);
      if (applied.applied === 0) return 0;
      world = applied.world;
      const shape = resolveShape(world, terrain);
      const dressing = resolveDressing(shape);
      view.setTown(shape, dressing, { spread: false });
      life.sync({ shape, dressing });
      return applied.applied;
    },
    get started() { return view.started?.() !== false; },
    stats: () => ({ frames, actors: actors.size }),
    destroy() {
      dead = true;
      actors.clear();
      overlay.remove();
      life.dispose();
      view.dispose();
    },
  };
  return handle;
}

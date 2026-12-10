// 3D 层：一个盖在 Phaser 画布上面的 div，里面是 Little City 的 canvas。
// 负责：创建/销毁 townview、尺寸跟随、旋转与缩放手势、点击识别、帧率监视。
// 移动、碰撞、联网、寻路、地块逻辑都不在这里——它们仍由 scene.ts 负责，3D 只换画法和输入映射。
import type { LiveData } from './mapping';
import type { LiveHandle, TownViewModule } from './types';

const ZOOM_MAX = 6;
const ROTATE_STEP = 45;

export interface LayerHooks {
  /** 点击（没有拖动的短按）：x、y 是相对 3D 画布左上角的 CSS 像素 */
  onTap(x: number, y: number): void;
  /** 帧率持续太低：宿主应退回 2D */
  onSlow(fps: number): void;
}

export class LiveLayer {
  readonly box: HTMLElement;
  readonly canvas: HTMLCanvasElement;
  readonly handle: LiveHandle;
  private pointers = new Map<number, { x: number; y: number; sx: number; sy: number; t: number; btn: number; moved: boolean }>();
  private pinchDist = 0;
  private noTapUntil = 0;
  private ro: ResizeObserver;
  private yawGoal: number;
  // 帧率监视：启动后 warm 秒内不算（着色器编译会卡）；之后每秒一格，连续 slowSecs 格低于 minFps 就报告
  private fpsAt = 0; private fpsFrames = 0; private slowRun = 0; private warm = 5000; private t0 = performance.now();
  lastFps = 60;
  private dead = false;

  constructor(parent: HTMLElement, readonly data: LiveData, mod: TownViewModule, private hooks: LayerHooks) {
    this.box = document.createElement('div');
    this.box.className = 'live-box';
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'live-canvas';
    this.box.appendChild(this.canvas);
    parent.appendChild(this.box);
    const narrow = window.innerWidth < 700;
    try {
      this.handle = mod.mount(this.canvas, {
        code: data.code,
        // 开场机位沿用烘焙时的角度，放大到能看清人；窄屏近一点（手机屏小）
        pose: { yaw: data.pose.yaw, pitch: data.pose.pitch, zoom: narrow ? 2.2 : 2.4, target: data.pose.target },
      });
    } catch (e) { this.box.remove(); throw e; }
    this.yawGoal = data.pose.yaw;
    const fit = (): void => this.handle.resize(Math.max(1, this.box.clientWidth), Math.max(1, this.box.clientHeight));
    this.ro = new ResizeObserver(fit);
    this.ro.observe(this.box);
    fit();
    this.bind();
  }

  // ───── 相机 ─────
  get yaw(): number { return this.handle.getCamera().yaw; }
  /** 每次转 45 度，平滑过去（Little City 的相机自己会缓动） */
  rotate(dir: 1 | -1): void { this.rotateBy(dir * ROTATE_STEP, true); }
  private rotateBy(deg: number, snap: boolean): void {
    this.yawGoal += deg;
    if (snap) this.yawGoal = Math.round(this.yawGoal / ROTATE_STEP) * ROTATE_STEP;
    this.handle.setCamera({ yaw: this.yawGoal });
  }
  zoomBy(f: number): void {
    const z = Math.min(ZOOM_MAX, this.handle.getCamera().zoom * f);
    this.handle.setCamera({ zoom: z });
  }

  // ───── 手势 ─────
  private rel(e: { clientX: number; clientY: number }): [number, number] {
    const r = this.canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private bind(): void {
    const c = this.canvas;
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('wheel', (e) => { e.preventDefault(); this.zoomBy(e.deltaY > 0 ? 0.9 : 1.1); }, { passive: false });
    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t: performance.now(), btn: e.button, moved: false });
      if (this.pointers.size === 2) { this.pinchDist = this.dist(); this.noTapUntil = performance.now() + 400; }
    });
    c.addEventListener('pointermove', (e) => {
      const p = this.pointers.get(e.pointerId);
      if (!p) return;
      const dx = e.clientX - p.x, dy = e.clientY - p.y;
      p.x = e.clientX; p.y = e.clientY;
      if (this.pointers.size >= 2) {
        // 双指：按两指距离缩放；这次手势不算点击
        const d = this.dist();
        if (this.pinchDist > 0 && d > 0) this.zoomBy(d / this.pinchDist);
        this.pinchDist = d;
        this.noTapUntil = performance.now() + 400;
        p.moved = true;
        return;
      }
      // 右键、中键拖动，或左键/单指拖过 8 像素：旋转（水平拖动转偏航角）；拖过之后这次按下不再算点击
      if (!p.moved && (p.btn !== 0 || Math.hypot(e.clientX - p.sx, e.clientY - p.sy) > 8)) p.moved = true;
      if (p.moved) this.rotateBy(-dx * 0.35, false);
    });
    const up = (e: PointerEvent): void => {
      const p = this.pointers.get(e.pointerId);
      this.pointers.delete(e.pointerId);
      if (this.pointers.size < 2) this.pinchDist = 0;
      if (!p || e.type === 'pointercancel') return;
      const now = performance.now();
      if (p.btn === 0 && !p.moved && now - p.t < 400 && now > this.noTapUntil && this.pointers.size === 0) {
        const [x, y] = this.rel(e);
        this.hooks.onTap(x, y);
      }
    };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
  }

  private dist(): number {
    const [a, b] = [...this.pointers.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  }

  // ───── 每帧 ─────
  frame(dtSec: number): void {
    if (this.dead) return;
    this.handle.tick(dtSec);
    const now = performance.now();
    if (!this.fpsAt) this.fpsAt = now;
    this.fpsFrames++;
    if (now - this.fpsAt >= 1000) {
      const fps = (this.fpsFrames * 1000) / (now - this.fpsAt);
      this.fpsAt = now; this.fpsFrames = 0;
      // 页面在后台时浏览器会降帧，不能算设备慢；刚启动（着色器编译）也不算
      if (document.visibilityState !== 'visible' || now - this.t0 < this.warm || !this.handle.started) { this.slowRun = 0; return; }
      this.lastFps = fps;
      this.slowRun = fps < 10 ? this.slowRun + 1 : 0;
      if (this.slowRun >= 5) { this.slowRun = 0; this.hooks.onSlow(fps); }
    }
  }

  destroy(): void {
    this.dead = true;
    this.ro.disconnect();
    try { this.handle.destroy(); } catch { /* 已经坏了就算了 */ }
    this.box.remove();
  }
}

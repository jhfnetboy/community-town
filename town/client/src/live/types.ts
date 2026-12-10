// townview.js（experiments/littlecity/live-view/townview.ts 的构建产物）对前端暴露的接口。
// 这里只写类型：townview.js 在运行时由 /live/townview.js 动态加载，不进主包。
import type { Vec3 } from './mapping';

export interface Pose { yaw: number; pitch: number; zoom: number; target: Vec3 }
export interface ActorOpts { name?: string; skin?: string; self?: boolean; pos?: Vec3; face?: [number, number]; moving?: boolean }
export type Decorator = (ctx: CanvasRenderingContext2D, w2s: (p: Vec3) => [number, number], now: number) => void;

/** 跟 Little City 的 placeBlock / eraseBlock 对齐的编辑。kind 用字符串，引擎不认的会被跳过。 */
export type LiveEdit =
  | { type: 'placeBlock'; cell: number; kind: string; color: number | 'auto'; from: number | null; rot?: 0 | 1 | 2 | 3; style?: number }
  | { type: 'eraseBlock'; cell: number };

export interface LiveHandle {
  resize(w: number, h: number): void;
  getCamera(): Pose;
  setCamera(p: Partial<Pose>): void;
  zoomBy(f: number): void;
  worldToScreen(p: Vec3): [number, number];
  groundAt(x: number, y: number): Vec3 | null;
  groundY(x: number, z: number): number;
  setActor(id: string, o: ActorOpts): void;
  removeActor(id: string): void;
  clearActors(): void;
  emote(id: string, text: string, ms?: number): void;
  headScreen(id: string): [number, number] | null;
  follow(id: string | null): void;
  setDecorator(fn: Decorator | null): void;
  tick(dt: number): void;
  /** 在已解码的世界上应用编辑。返回实际放进去的条数。 */
  applyEdits(edits: readonly LiveEdit[]): number;
  readonly started: boolean;
  stats(): { frames: number; actors: number };
  destroy(): void;
}

export interface TownViewModule {
  mount(canvas: HTMLCanvasElement, opts: { code: string; pose?: Partial<Pose>; pixelRatio?: number }): LiveHandle;
}

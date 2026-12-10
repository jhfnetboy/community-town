// TownRoom 的纯逻辑：视野区块、移动校验、靠近成组、限流。
// 不依赖 Workers 运行时，方便用 vitest 在 node 里测试。思路借鉴 WorkAdventure，代码为自写。
import {
  FOOT_DY, GROUP_MIN_DIST, GROUP_RADIUS, MAX_PER_GROUP, MAX_VIEW_ZONES, SPEED_PX_S, ZONE_PX,
  type Viewport,
} from '../../shared/protocol';
import { cellAt, isBlocked, type ParsedMap } from '../../shared/tmj';

// ───────────── 视野区块 ─────────────

const ZONE_STRIDE = 4096; // 区块键 = zy * ZONE_STRIDE + zx，横向最多 4096 个区块（131 万像素），够用

export const zoneKey = (zx: number, zy: number) => zy * ZONE_STRIDE + zx;
/** 像素坐标所在区块的键；坐标裁到 >= 0 */
export function zoneOf(x: number, y: number): number {
  const zx = Math.min(ZONE_STRIDE - 1, Math.max(0, Math.floor(x / ZONE_PX)));
  const zy = Math.max(0, Math.floor(y / ZONE_PX));
  return zoneKey(zx, zy);
}

/** 把一维区间 [a, b] 对应的区块范围裁成最多 max 个，围绕中心裁剪 */
function zoneRange(a: number, b: number, max: number): [number, number] {
  let lo = Math.max(0, Math.floor(a / ZONE_PX)), hi = Math.min(ZONE_STRIDE - 1, Math.floor(b / ZONE_PX));
  if (hi < lo) hi = lo;
  const n = hi - lo + 1;
  if (n > max) {
    const mid = Math.floor((lo + hi) / 2);
    lo = Math.max(0, mid - Math.floor(max / 2));
    hi = lo + max - 1;
  }
  return [lo, hi];
}

/**
 * 视口 → 区块键集合。非法值（非数组、非有限数、反向矩形）返回 null，调用方应忽略。
 * 覆盖的区块超过 MAX_VIEW_ZONES × MAX_VIEW_ZONES 时围绕中心裁剪。
 */
export function zonesOfViewport(vp: unknown): Set<number> | null {
  if (!Array.isArray(vp) || vp.length !== 4) return null;
  const [x0, y0, x1, y1] = vp as number[];
  for (const v of vp) if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  if (x1! < x0! || y1! < y0!) return null;
  const [zx0, zx1] = zoneRange(x0!, x1!, MAX_VIEW_ZONES);
  const [zy0, zy1] = zoneRange(y0!, y1!, MAX_VIEW_ZONES);
  const s = new Set<number>();
  for (let zy = zy0; zy <= zy1; zy++) for (let zx = zx0; zx <= zx1; zx++) s.add(zoneKey(zx, zy));
  return s;
}

/** 以某点为中心的默认视口（新连接还没发 vp 时用） */
export const defaultViewport = (x: number, y: number, halfW = 640, halfH = 480): Viewport => [x - halfW, y - halfH, x + halfW, y + halfH];

export function sameSet<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

/** 可见集合的差集：enter = 新看到的，leave = 不再看到的 */
export function diffVisible<T>(current: ReadonlySet<T>, next: ReadonlySet<T>): { enter: T[]; leave: T[] } {
  const enter: T[] = [], leave: T[] = [];
  for (const x of next) if (!current.has(x)) enter.push(x);
  for (const x of current) if (!next.has(x)) leave.push(x);
  return { enter, leave };
}

// ───────────── 移动校验 ─────────────

/** 允许的最大「时间差」，防止长时间不动后一次瞬移 */
const MAX_DT_MS = 1000;
const SLACK_PX = 16;
const SPEED_FACTOR = 1.5;
/** 位移预算上限：SLACK + 速度上限 × 1.5 × MAX_DT */
const BUDGET_CAP = SLACK_PX + (SPEED_PX_S * SPEED_FACTOR * MAX_DT_MS) / 1000;

export interface MoveState { x: number; y: number; t: number; budget: number }
export const newMoveState = (x: number, y: number, t: number): MoveState => ({ x, y, t, budget: SLACK_PX });

export type MoveVerdict = { ok: true } | { ok: false; reason: 'shape' | 'speed' | 'blocked' };

/** 脚下这一格被底图挡住，或被盖房叠加上的实心方块挡住。出界也算挡住。 */
function footBlocked(map: ParsedMap, extra: ReadonlySet<number> | undefined, px: number, py: number): boolean {
  if (isBlocked(map, px, py)) return true;
  if (!extra || extra.size === 0) return false;
  const i = cellAt(map, px, py);
  return i >= 0 && extra.has(i);
}

/**
 * 校验一次移动并（通过时）更新状态。
 * 用「位移预算」（漏桶）实现设计里的「速度上限 × 时间差 × 1.5 + 16px」：
 * 预算随时间按 速度×1.5 回充、上限 BUDGET_CAP，每次移动消耗位移长度。
 * 这样连发大量小步的 mv 也跑不过速度上限。不通过时不改变状态。
 * extra 是盖房叠加上的挡路格（底图 blocked 不动）。
 */
export function validateMove(map: ParsedMap, st: MoveState, x: unknown, y: unknown, now: number, extra?: ReadonlySet<number>): MoveVerdict {
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return { ok: false, reason: 'shape' };
  const nx = Math.round(x), ny = Math.round(y);
  const dt = Math.min(MAX_DT_MS, Math.max(0, now - st.t));
  const budget = Math.min(BUDGET_CAP, st.budget + (SPEED_PX_S * SPEED_FACTOR * dt) / 1000);
  const dist = Math.hypot(nx - st.x, ny - st.y);
  if (dist > budget) return { ok: false, reason: 'speed' };
  if (footBlocked(map, extra, nx, ny + FOOT_DY)) return { ok: false, reason: 'blocked' };
  st.x = nx; st.y = ny; st.t = now; st.budget = budget - dist;
  return { ok: true };
}

/**
 * 从 from 这格出发，找最近的可走格（底图和 extra 都不挡）。
 * 四向广度优先；from 自己能走就返回它。整张图都走不了返回 -1。
 */
export function nearestOpenCell(map: ParsedMap, extra: ReadonlySet<number> | undefined, from: number): number {
  const n = map.cols * map.rows;
  const open = (i: number) => i >= 0 && i < n && map.blocked[i] !== 1 && !extra?.has(i);
  if (open(from)) return from;
  if (from < 0 || from >= n) return -1;
  const q = [from];
  const seen = new Set<number>([from]);
  for (let head = 0; head < q.length; head++) {
    const cur = q[head]!;
    const col = cur % map.cols;
    const neighbors = [col > 0 ? cur - 1 : -1, col < map.cols - 1 ? cur + 1 : -1, cur - map.cols, cur + map.cols];
    for (const next of neighbors) {
      if (next < 0 || next >= n || seen.has(next)) continue;
      seen.add(next);
      if (open(next)) return next;
      // 只穿过玩家方块盖住的格往外找；地图本身的墙不能穿，否则会被推到墙另一侧（#24 F1）
      if (extra?.has(next) && map.blocked[next] !== 1) q.push(next);
    }
  }
  return -1;
}

// ───────────── 限流 ─────────────

/** 滑动窗口限流：windowMs 内最多 max 次 */
export class RateLimiter {
  private hits: number[] = [];
  constructor(private max: number, private windowMs: number) {}
  allow(now: number): boolean {
    const from = now - this.windowMs;
    while (this.hits.length && this.hits[0]! <= from) this.hits.shift();
    if (this.hits.length >= this.max) return false;
    this.hits.push(now);
    return true;
  }
}

// ───────────── 靠近成组 ─────────────

interface GP { id: string; x: number; y: number; moving: boolean; silent: boolean; gid: string | null; cell: number }

export interface GroupDelta {
  /** 成员有变化、仍然存在的组（给组里每个人发 g） */
  changed: string[];
  /** 离开了组（或组解散）而现在不在任何组的人（发 g(gid=null)） */
  left: string[];
}

const HASH_CELL = GROUP_MIN_DIST;
const hashKey = (x: number, y: number) => Math.max(0, Math.floor(x / HASH_CELL)) + Math.max(0, Math.floor(y / HASH_CELL)) * 65536;

/**
 * 成组模拟（空间哈希）：
 *  - 落单且静止的两人相距 ≤ GROUP_MIN_DIST 成组；
 *  - 静止的人加入已有组：到组质心距离 ≤ GROUP_RADIUS 且组未满（MAX_PER_GROUP）；
 *  - 移动中的人不会入组；组员离质心 > GROUP_RADIUS 或进入静音格就离组；
 *  - 只剩一人时组解散。
 */
export class GroupSim {
  private players = new Map<string, GP>();
  private groups = new Map<string, Set<string>>();
  private hash = new Map<number, Set<string>>();
  private seq = 0;

  groupOf(id: string): string | null { return this.players.get(id)?.gid ?? null; }
  membersOf(gid: string): string[] { return [...(this.groups.get(gid) ?? [])]; }
  groupCount(): number { return this.groups.size; }

  private hashMove(p: GP, x: number, y: number) {
    const k = hashKey(x, y);
    if (k !== p.cell) {
      if (p.cell >= 0) { const s = this.hash.get(p.cell); s?.delete(p.id); if (s && s.size === 0) this.hash.delete(p.cell); }
      let s = this.hash.get(k); if (!s) { s = new Set(); this.hash.set(k, s); }
      s.add(p.id); p.cell = k;
    }
  }

  private centroid(gid: string): { x: number; y: number } {
    const g = this.groups.get(gid)!;
    let sx = 0, sy = 0;
    for (const id of g) { const p = this.players.get(id)!; sx += p.x; sy += p.y; }
    return { x: sx / g.size, y: sy / g.size };
  }

  private leave(p: GP, changed: Set<string>, left: Set<string>) {
    const gid = p.gid; if (!gid) return;
    const g = this.groups.get(gid)!;
    g.delete(p.id); p.gid = null; left.add(p.id);
    if (g.size <= 1) {
      for (const mid of g) { this.players.get(mid)!.gid = null; left.add(mid); }
      this.groups.delete(gid); changed.delete(gid);
    } else changed.add(gid);
  }

  /** 玩家位置或状态变化时调用（首次调用即加入模拟） */
  upsert(id: string, x: number, y: number, moving: boolean, silent: boolean): GroupDelta {
    let p = this.players.get(id);
    if (!p) { p = { id, x, y, moving, silent, gid: null, cell: -1 }; this.players.set(id, p); }
    p.x = x; p.y = y; p.moving = moving; p.silent = silent;
    this.hashMove(p, x, y);
    const changed = new Set<string>(), left = new Set<string>();

    if (p.gid) {
      const c = this.centroid(p.gid);
      if (p.silent || Math.hypot(p.x - c.x, p.y - c.y) > GROUP_RADIUS) this.leave(p, changed, left);
    }
    if (!p.gid && !p.moving && !p.silent) this.tryJoin(p, changed, left);
    return { changed: [...changed], left: [...left] };
  }

  private tryJoin(p: GP, changed: Set<string>, left: Set<string>) {
    // 附近的人：哈希格 ±2（质心在 48px 内的组，其成员最远在 96px 内）
    const cx = Math.max(0, Math.floor(p.x / HASH_CELL)), cy = Math.max(0, Math.floor(p.y / HASH_CELL));
    const nearGroups = new Set<string>();
    let solo: GP | null = null, soloD = Infinity;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const gx = cx + dx, gy = cy + dy;
      if (gx < 0 || gy < 0) continue;
      const cell = this.hash.get(gx + gy * 65536); if (!cell) continue;
      for (const qid of cell) {
        if (qid === p.id) continue;
        const q = this.players.get(qid)!;
        if (q.gid) nearGroups.add(q.gid);
        else if (!q.moving && !q.silent) {
          const d = Math.hypot(q.x - p.x, q.y - p.y);
          if (d <= GROUP_MIN_DIST && d < soloD) { solo = q; soloD = d; }
        }
      }
    }
    // 先找能加入的已有组（离质心最近的）
    let best: string | null = null, bestD = Infinity;
    for (const gid of nearGroups) {
      if (this.groups.get(gid)!.size >= MAX_PER_GROUP) continue;
      const c = this.centroid(gid), d = Math.hypot(p.x - c.x, p.y - c.y);
      if (d <= GROUP_RADIUS && d < bestD) { best = gid; bestD = d; }
    }
    if (best) {
      this.groups.get(best)!.add(p.id); p.gid = best; changed.add(best); left.delete(p.id);
      return;
    }
    if (solo) {
      const gid = `g${++this.seq}`;
      this.groups.set(gid, new Set([p.id, solo.id]));
      p.gid = gid; solo.gid = gid; changed.add(gid); left.delete(p.id);
    }
  }

  remove(id: string): GroupDelta {
    const p = this.players.get(id);
    if (!p) return { changed: [], left: [] };
    const changed = new Set<string>(), left = new Set<string>();
    this.leave(p, changed, left);
    left.delete(id);
    if (p.cell >= 0) { const s = this.hash.get(p.cell); s?.delete(id); if (s && s.size === 0) this.hash.delete(p.cell); }
    this.players.delete(id);
    return { changed: [...changed], left: [...left] };
  }
}

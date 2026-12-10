// 2D 像素坐标（服务器坐标）↔ Little City 世界坐标。纯函数，不依赖 DOM，可在 node 里单测。
// 数据来自烘焙时生成的 live.json 的 cells（约定见 docs 与 live.json 说明）：
//   cells[row * cols + col] = 该 2D 格子中心在烘焙画面里落在哪一列地面顶面上对应的世界点 [x, y, z]，不在地面上则为 null。
//   x、z 是 Little City 格子单位（可带小数），y = 高度层数 * CELL_H（世界单位）。
export type Vec3 = [number, number, number];
export interface LivePose { yaw: number; pitch: number; zoom: number; target: Vec3 }
export interface LiveData {
  version: 1;
  code: string;
  pose: LivePose;
  image: number;
  tile: number;
  cols: number;
  rows: number;
  cells: (Vec3 | null)[];
}

/** Little City 地图一边的格数（SIZE_X = SIZE_Z = 48）。像素每世界单位 = image / 48 */
export const LC_SIZE = 48;

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isPosInt = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0;

/** 校验 live.json；不合格返回 null（前端就留在 2D） */
export function parseLive(j: unknown): LiveData | null {
  if (!j || typeof j !== 'object') return null;
  const o = j as Record<string, unknown>;
  if (o.version !== 1 || typeof o.code !== 'string' || !o.code) return null;
  const { tile, cols, rows, image } = o;
  if (!isPosInt(tile) || !isPosInt(cols) || !isPosInt(rows) || !isPosInt(image)) return null;
  if (cols * tile > image || rows * tile > image) return null;
  if (!Array.isArray(o.cells) || o.cells.length !== cols * rows) return null;
  const p = o.pose as Record<string, unknown> | undefined;
  if (!p || !isNum(p.yaw) || !isNum(p.pitch) || !isNum(p.zoom) || !Array.isArray(p.target) || p.target.length !== 3 || !p.target.every(isNum)) return null;
  for (const c of o.cells) {
    if (c === null) continue;
    if (!Array.isArray(c) || c.length !== 3 || !c.every(isNum)) return null;
  }
  return o as unknown as LiveData;
}

const SAME_H = 1e-3;

/** 在 (c, r) 周围由近到远找第一个有世界点的格子（半径不超过 maxR），用于脚下恰好没有数据时兜底 */
function nearestFilled(d: LiveData, c: number, r: number, maxR: number): Vec3 | null {
  let best: Vec3 | null = null, bd = Infinity;
  for (let dr = -maxR; dr <= maxR; dr++) for (let dc = -maxR; dc <= maxR; dc++) {
    const cc = c + dc, rr = r + dr;
    if (cc < 0 || rr < 0 || cc >= d.cols || rr >= d.rows) continue;
    const v = d.cells[rr * d.cols + cc];
    if (!v) continue;
    const dist = dc * dc + dr * dr;
    if (dist < bd) { bd = dist; best = v; }
  }
  return best ? [best[0], best[1], best[2]] : null; // 副本：调用方改了也不会弄坏 live.json 数据
}

/**
 * 服务器坐标（脚底，像素：px = x，py = y + FOOT_DY）→ 世界点。
 * 取脚下周围四个格子中心的世界点：同一高度的做双线性插值，高度不同的只信最近的那一格所在的高度；
 * 周围四格都没有数据时，在两格范围内找最近的有数据的格子。完全没有则返回 null。
 */
export function pxToWorld(d: LiveData, px: number, py: number): Vec3 | null {
  const u = px / d.tile - 0.5, v = py / d.tile - 0.5;
  const c0 = Math.floor(u), r0 = Math.floor(v);
  const fu = u - c0, fv = v - r0;
  const corners = [
    { c: c0, r: r0, w: (1 - fu) * (1 - fv) }, { c: c0 + 1, r: r0, w: fu * (1 - fv) },
    { c: c0, r: r0 + 1, w: (1 - fu) * fv }, { c: c0 + 1, r: r0 + 1, w: fu * fv },
  ].map((k) => ({ ...k, p: k.c >= 0 && k.r >= 0 && k.c < d.cols && k.r < d.rows ? d.cells[k.r * d.cols + k.c] ?? null : null }));
  const have = corners.filter((k) => k.p);
  if (!have.length) return nearestFilled(d, Math.round(u), Math.round(v), 2);
  const near = have.reduce((a, b) => (b.w > a.w ? b : a));
  const ny = near.p![1];
  let sw = 0, x = 0, y = 0, z = 0;
  for (const k of have) {
    if (Math.abs(k.p![1] - ny) > SAME_H) continue;
    sw += k.w; x += k.p![0] * k.w; y += k.p![1] * k.w; z += k.p![2] * k.w;
  }
  if (sw <= 1e-9) return [...near.p!] as Vec3;
  return [x / sw, y / sw, z / sw];
}

/** 世界点最近的、有数据的 2D 格子（xz 距离为主，高度差也算一点）。返回格子下标；没有数据或比 maxDist（世界单位）还远返回 -1。 */
export function worldToCell(d: LiveData, p: Vec3, maxDist = Infinity): number {
  let best = -1, bd = maxDist * maxDist;
  for (let i = 0; i < d.cells.length; i++) {
    const c = d.cells[i];
    if (!c) continue;
    const dx = c[0] - p[0], dz = c[2] - p[2], dy = c[1] - p[1];
    const dist = dx * dx + dz * dz + dy * dy;
    if (dist < bd) { bd = dist; best = i; }
  }
  return best;
}

/** 屏幕方向（rx 向右为正，ry 向下为正）按相机偏航角 yaw（度）换成世界地面方向 [x, z]，不归一化。 */
export function screenToWorldDir(yawDeg: number, rx: number, ry: number): [number, number] {
  const a = (yawDeg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const up = -ry;
  // 屏幕右 = [cos, -sin]；屏幕上（地面上）= [-sin, -cos]
  return [c * rx - s * up, -s * rx - c * up];
}

/**
 * 键盘：屏幕方向 → 2D 像素位移方向（单位向量）。先换成世界方向，再用脚下的局部雅可比矩阵换回像素方向，
 * 这样山坡上屏幕「上」也真的是屏幕上方；矩阵不靠谱（奇异、方向偏太多、没数据）时退回「世界 xz = 像素 xy」。
 */
export function screenDirToPx(d: LiveData, px: number, py: number, yawDeg: number, rx: number, ry: number): [number, number] {
  const [wx, wz] = screenToWorldDir(yawDeg, rx, ry);
  const wl = Math.hypot(wx, wz);
  if (wl < 1e-9) return [0, 0];
  const nom: [number, number] = [wx / wl, wz / wl];
  const e = d.tile / 2;
  const a = pxToWorld(d, px - e, py), b = pxToWorld(d, px + e, py), c = pxToWorld(d, px, py - e), f = pxToWorld(d, px, py + e);
  if (!a || !b || !c || !f) return nom;
  // J：每个像素对应的世界 xz 变化。列 0 对 px，列 1 对 py。
  const j00 = (b[0] - a[0]) / (2 * e), j10 = (b[2] - a[2]) / (2 * e);
  const j01 = (f[0] - c[0]) / (2 * e), j11 = (f[2] - c[2]) / (2 * e);
  const det = j00 * j11 - j01 * j10;
  const scale = Math.abs(j00 * j11) + Math.abs(j01 * j10);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-3 * Math.max(scale, 1e-12)) return nom;
  const dx = (j11 * nom[0] - j01 * nom[1]) / det, dy = (-j10 * nom[0] + j00 * nom[1]) / det;
  const l = Math.hypot(dx, dy);
  if (!Number.isFinite(l) || l < 1e-12) return nom;
  const out: [number, number] = [dx / l, dy / l];
  // 和名义方向差超过约 60 度就不信矩阵（数据边缘、高度突变处会这样）
  if (out[0] * nom[0] + out[1] * nom[1] < 0.5) return nom;
  return out;
}

/** 朝向 0 下 1 左 2 右 3 上 → 世界地面单位向量 [x, z]（烘焙机位 yaw 0：2D 的 x 对世界 x，2D 的 y 对世界 z） */
export function faceToWorld(d: 0 | 1 | 2 | 3): [number, number] {
  return d === 0 ? [0, 1] : d === 1 ? [-1, 0] : d === 2 ? [1, 0] : [0, -1];
}

/** 沿一个 2D 矩形的四条边每隔 step 像素取点，换成世界点（地块边框用）；缺数据的点跳过。 */
export function rectOutline(d: LiveData, x: number, y: number, w: number, h: number, step = 16): Vec3[] {
  const pts: [number, number][] = [];
  const nx = Math.max(1, Math.round(w / step)), ny = Math.max(1, Math.round(h / step));
  for (let i = 0; i < nx; i++) pts.push([x + (w * i) / nx, y]);
  for (let i = 0; i < ny; i++) pts.push([x + w, y + (h * i) / ny]);
  for (let i = 0; i < nx; i++) pts.push([x + w - (w * i) / nx, y + h]);
  for (let i = 0; i < ny; i++) pts.push([x, y + h - (h * i) / ny]);
  const out: Vec3[] = [];
  for (const [px, py] of pts) { const p = pxToWorld(d, px, py); if (p) out.push(p); }
  return out;
}

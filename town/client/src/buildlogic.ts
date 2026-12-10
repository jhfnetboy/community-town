// 盖房的纯逻辑：方块表、一列上最低可放的高度、实心方块挡住的 2D 格。
// 3D 编辑的形状跟 Little City 的 placeBlock / eraseBlock 对齐，这里不引用它的代码。
import { MAX_LAYERS, SOLID_KINDS, cellXYZ, type BuildBlock, type BuildSpec } from '../../shared/build';

export interface PlaceEdit {
  type: 'placeBlock';
  cell: number;
  kind: string;
  color: number;
  from: null;
  rot: 0 | 1 | 2 | 3;
  style: number;
}
export interface EraseEdit { type: 'eraseBlock'; cell: number }
export type LiveEdit = PlaceEdit | EraseEdit;

export const placeEdit = (b: BuildBlock): PlaceEdit => ({
  type: 'placeBlock', cell: b.cell, kind: b.kind, color: b.color, from: null, rot: b.rot, style: b.style,
});
export const eraseEdit = (cell: number): EraseEdit => ({ type: 'eraseBlock', cell });

/** 按 seq 升序写入。同一格后者覆盖前者。 */
export function loadBlocks(list: readonly BuildBlock[]): Map<number, BuildBlock> {
  const table = new Map<number, BuildBlock>();
  for (const b of [...list].sort((a, c) => a.seq - c.seq)) table.set(b.cell, b);
  return table;
}

/**
 * 用权威的方块表替换 prev。多出来的格子放一块，少掉的拆掉，种类或外观变了先拆再放。
 * 3D 还没挂上时，这些编辑先排队，挂上之后一次重放。
 */
export function syncTable(prev: ReadonlyMap<number, BuildBlock>, nextList: readonly BuildBlock[]): { table: Map<number, BuildBlock>; edits: LiveEdit[] } {
  const table = loadBlocks(nextList);
  const edits: LiveEdit[] = [];
  for (const cell of prev.keys()) if (!table.has(cell)) edits.push(eraseEdit(cell));
  for (const b of [...table.values()].sort((a, c) => a.seq - c.seq)) {
    const old = prev.get(b.cell);
    if (!old) edits.push(placeEdit(b));
    else if (old.kind !== b.kind || old.color !== b.color || old.rot !== b.rot || old.style !== b.style) {
      edits.push(eraseEdit(b.cell), placeEdit(b));
    }
  }
  return { table, edits };
}

export function placeInto(prev: ReadonlyMap<number, BuildBlock>, b: BuildBlock): { table: Map<number, BuildBlock>; edits: LiveEdit[] } {
  const table = new Map(prev);
  table.set(b.cell, b);
  return { table, edits: [placeEdit(b)] };
}

export function eraseFrom(prev: ReadonlyMap<number, BuildBlock>, cell: number): { table: Map<number, BuildBlock>; edits: LiveEdit[] } {
  const table = new Map(prev);
  table.delete(cell);
  return { table, edits: [eraseEdit(cell)] };
}

export type PlaceSpot = { ok: true; y: number } | { ok: false; reason: 'full' | 'nosupport' };

/**
 * 这一列最低能放的 y。没有方块就是地面 h。
 * 最上面一块是实心（SOLID_KINDS）就放在它上面；否则不能叠。
 * 超过 h + MAX_LAYERS - 1 算满了。
 */
export function lowestPlaceY(h: number, stack: readonly { y: number; kind: string }[]): PlaceSpot {
  if (stack.length === 0) return { ok: true, y: h };
  let top = stack[0]!;
  for (const b of stack) if (b.y > top.y) top = b;
  if (!SOLID_KINDS.has(top.kind)) return { ok: false, reason: 'nosupport' };
  const y = top.y + 1;
  if (y > h + MAX_LAYERS - 1) return { ok: false, reason: 'full' };
  return { ok: true, y };
}

export interface LotColumn {
  x: number;
  z: number;
  h: number;
  layers: number;
  top: BuildBlock | null;
  place: PlaceSpot;
}

/** 把一块地的列排成顶视网格：行是 z（小的在上），列是 x（小的在左）。空位是 null。 */
export function layoutLot(cols: readonly [number, number, number][], blocks: readonly BuildBlock[]): { nx: number; nz: number; grid: (LotColumn | null)[][] } | null {
  if (!cols.length) return null;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [x, z] of cols) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (z < z0) z0 = z;
    if (z > z1) z1 = z;
  }
  const nx = x1 - x0 + 1, nz = z1 - z0 + 1;
  const grid: (LotColumn | null)[][] = Array.from({ length: nz }, () => Array<LotColumn | null>(nx).fill(null));
  for (const [x, z, h] of cols) {
    const inCol = blocks.filter((b) => { const p = cellXYZ(b.cell); return p.x === x && p.z === z; });
    let top: BuildBlock | null = null;
    for (const b of inCol) if (!top || cellXYZ(b.cell).y > cellXYZ(top.cell).y) top = b;
    grid[z - z0]![x - x0] = {
      x, z, h, layers: inCol.length, top,
      place: lowestPlaceY(h, inCol.map((b) => ({ y: cellXYZ(b.cell).y, kind: b.kind }))),
    };
  }
  return { nx, nz, grid };
}

/** 实心方块挡住的 2D 格（build.json 的 cells）。fence 不挡。同一格只记一次。 */
export function blockedByBuild(spec: BuildSpec, blocks: Iterable<BuildBlock>): number[] {
  const seen = new Set<number>();
  const out: number[] = [];
  for (const b of blocks) {
    if (!SOLID_KINDS.has(b.kind)) continue;
    const { x, z } = cellXYZ(b.cell);
    const cells = spec.cells[`${x},${z}`];
    if (!cells) continue;
    for (const i of cells) if (!seen.has(i)) { seen.add(i); out.push(i); }
  }
  return out;
}

/** 底图 blocked 加盖房挡住的格。不改原来的数组。 */
export function mergeBlocked(base: Uint8Array, extra: Iterable<number>): Uint8Array {
  const out = new Uint8Array(base);
  for (const i of extra) if (i >= 0 && i < out.length) out[i] = 1;
  return out;
}

/** 地图同目录的 build.json。没有这个文件的小镇不能盖房。 */
export function buildSpecUrl(mapUrl: string, base: string): string {
  const u = new URL(mapUrl, base);
  const i = u.pathname.lastIndexOf('/');
  u.pathname = `${u.pathname.slice(0, i + 1)}build.json`;
  return `${u.pathname}${u.search}`;
}

export function parseBuildSpec(raw: unknown): BuildSpec | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as { version?: unknown; lots?: unknown; cells?: unknown };
  if (o.version !== 1 || !o.lots || typeof o.lots !== 'object' || !o.cells || typeof o.cells !== 'object') return null;
  const lots: BuildSpec['lots'] = Object.create(null) as BuildSpec['lots'];
  for (const [id, v] of Object.entries(o.lots as Record<string, unknown>)) {
    if (!v || typeof v !== 'object') return null;
    const lot = v as { color?: unknown; cols?: unknown };
    if (typeof lot.color !== 'number' || !Array.isArray(lot.cols)) return null;
    const cols: [number, number, number][] = [];
    for (const c of lot.cols) {
      if (!Array.isArray(c) || c.length < 3 || typeof c[0] !== 'number' || typeof c[1] !== 'number' || typeof c[2] !== 'number') return null;
      cols.push([c[0], c[1], c[2]]);
    }
    lots[id] = { color: lot.color, cols };
  }
  const cells: Record<string, number[]> = {};
  for (const [k, v] of Object.entries(o.cells as Record<string, unknown>)) {
    if (!Array.isArray(v) || v.some((n) => typeof n !== 'number')) return null;
    cells[k] = v as number[];
  }
  return { version: 1, lots, cells };
}

// 盖房的纯逻辑：校验放 / 拆、碰撞叠加、解析 build.json。不碰数据库和背包。
import {
  BUILD_KINDS, MAX_LAYERS, SOLID_KINDS, cellKey, cellXYZ, isBuildKind,
  type BuildBlock, type BuildSpec,
} from '../../shared/build';

export interface BuildReq {
  /** 操作的人 */
  uid: string;
  plot: string;
  cell: number;
  kind?: unknown;
  rot?: unknown;
  style?: unknown;
}

export type PlaceDecision =
  | { ok: true; plot: string; cell: number; kind: string; color: number; rot: 0 | 1 | 2 | 3; style: number }
  | { ok: false; text: string };

export type EraseDecision =
  | { ok: true; block: BuildBlock }
  | { ok: false; text: string };

const GRID = 48;
const H_MAX = 63;

function fail(text: string): { ok: false; text: string } {
  return { ok: false, text };
}

/** 先确认是这块地的主人，再谈格子。spec 为空表示这个镇没有合法的 build.json。 */
function ownLot(spec: BuildSpec | null, plot: string, uid: string, owner: string | null): { ok: true; spec: BuildSpec } | { ok: false; text: string } {
  if (!spec) return fail('这个小镇还不能盖房');
  // hasOwn：plot 来自客户端，不能把 lots 原型上的 constructor / toString 当成一块地
  if (!Object.hasOwn(spec.lots, plot)) return fail('这块地不能盖房');
  const lot = spec.lots[plot];
  if (!lot || !Array.isArray(lot.cols) || typeof lot.color !== 'number') return fail('这块地不能盖房');
  if (owner == null || owner !== uid) return fail('这块地不是你的');
  return { ok: true, spec };
}

function pose(kind: string, rot: unknown, style: unknown): { ok: true; rot: 0 | 1 | 2 | 3; style: number } | { ok: false } {
  if (kind === 'stairs') {
    const r = rot === undefined ? 0 : rot;
    if (r !== 0 && r !== 1 && r !== 2 && r !== 3) return { ok: false };
    return { ok: true, rot: r, style: 0 };
  }
  if (kind === 'house') {
    const s = style === undefined ? 0 : style;
    if (typeof s !== 'number' || !Number.isInteger(s) || s < 0 || s > 6) return { ok: false };
    return { ok: true, rot: 0, style: s };
  }
  return { ok: true, rot: 0, style: 0 };
}

/**
 * 能不能在这块建房地上放一块。
 * 拒绝顺序：没开盖房、地不在表里、不是地主、种类、格子、高度、朝向/样式、已有方块、悬空。
 */
export function checkPlace(spec: BuildSpec | null, blocks: readonly BuildBlock[], req: BuildReq, owner: string | null): PlaceDecision {
  const gate = ownLot(spec, req.plot, req.uid, owner);
  if (!gate.ok) return gate;
  if (!isBuildKind(req.kind) || !BUILD_KINDS.includes(req.kind)) return fail('不能放这种方块');
  const kind = req.kind;
  if (typeof req.cell !== 'number' || !Number.isInteger(req.cell) || req.cell < 0) return fail('这里放不了');
  const { x, y, z } = cellXYZ(req.cell);
  if (x > 47 || z > 47 || req.cell !== cellKey(x, y, z)) return fail('这里放不了');
  const col = gate.spec.lots[req.plot]!.cols.find(([cx, cz]) => cx === x && cz === z);
  if (!col) return fail('这里放不了');
  const h = col[2];
  // 不超过 Little City 的格子上限（y ≤ 63），否则客户端 canApply 会拒绝，各端重放会对不上
  if (y < h || y > h + MAX_LAYERS - 1 || y > H_MAX) return fail('这里放不了');
  const turned = pose(kind, req.rot, req.style);
  if (!turned.ok) return fail('这里放不了');
  if (blocks.some((b) => b.cell === req.cell)) return fail('这里已经有方块了');
  if (y !== h) {
    const below = cellKey(x, y - 1, z);
    const under = blocks.find((b) => b.cell === below && b.plot === req.plot);
    if (!under || !SOLID_KINDS.has(under.kind)) return fail('这里放不了');
  }
  return {
    ok: true, plot: req.plot, cell: req.cell, kind, color: gate.spec.lots[req.plot]!.color,
    rot: turned.rot, style: turned.style,
  };
}

/** 只能拆这块地上、本列最上面的那一块（正上方没有方块）。 */
export function checkErase(spec: BuildSpec | null, blocks: readonly BuildBlock[], req: BuildReq, owner: string | null): EraseDecision {
  const gate = ownLot(spec, req.plot, req.uid, owner);
  if (!gate.ok) return gate;
  if (typeof req.cell !== 'number' || !Number.isInteger(req.cell) || req.cell < 0) return fail('这里没有方块');
  const mine = blocks.filter((b) => b.cell === req.cell && b.plot === req.plot);
  if (mine.length !== 1) return fail('这里没有方块');
  const block = mine[0]!;
  const { x, y, z } = cellXYZ(block.cell);
  const above = cellKey(x, y + 1, z);
  if (blocks.some((b) => b.cell === above)) return fail('上面还有方块');
  return { ok: true, block };
}

/** 有实心方块的列 → 这些列在 build.json 里登记的 2D 格下标。栅栏不挡路。 */
export function blockedCells(spec: BuildSpec, blocks: readonly { cell: number; kind: string }[]): Set<number> {
  const out = new Set<number>();
  for (const b of blocks) {
    if (!SOLID_KINDS.has(b.kind)) continue;
    const { x, z } = cellXYZ(b.cell);
    const key = `${x},${z}`;
    if (!Object.hasOwn(spec.cells, key)) continue;
    const idxs = spec.cells[key];
    if (!idxs) continue;
    for (const i of idxs) out.add(i);
  }
  return out;
}

function intIn(v: unknown, lo: number, hi: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
}

/**
 * 严格解析 maps/<slug>/build.json。任一字段不合法就整份作废（返回 null），调用方当成这个镇不能盖房。
 * mapCols / mapRows 用来卡 cells 下标。
 */
export function parseBuildSpec(raw: unknown, mapCols: number, mapRows: number): BuildSpec | null {
  if (!intIn(mapCols, 1, 10_000) || !intIn(mapRows, 1, 10_000)) return null;
  const limit = mapCols * mapRows;
  if (limit > 1_000_000) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (o.version !== 1) return null;
  if (!o.lots || typeof o.lots !== 'object' || Array.isArray(o.lots)) return null;
  if (!o.cells || typeof o.cells !== 'object' || Array.isArray(o.cells)) return null;

  const lots: BuildSpec['lots'] = Object.create(null) as BuildSpec['lots'];
  // 一列只能属于一块地：两块地声明同一列时，各自的支撑和「上面还有」会互相卡住（#23 N2）
  const seen = new Set<string>();
  for (const [id, lot] of Object.entries(o.lots as Record<string, unknown>)) {
    if (!id) return null;
    if (!lot || typeof lot !== 'object' || Array.isArray(lot)) return null;
    const rec = lot as Record<string, unknown>;
    if (!intIn(rec.color, 0, 7)) return null;
    if (!Array.isArray(rec.cols)) return null;
    const cols: [number, number, number][] = [];
    for (const col of rec.cols) {
      if (!Array.isArray(col) || col.length !== 3) return null;
      const [x, z, h] = col;
      if (!intIn(x, 0, GRID - 1) || !intIn(z, 0, GRID - 1) || !intIn(h, 0, H_MAX)) return null;
      const key = `${x},${z}`;
      if (seen.has(key)) return null;
      seen.add(key);
      cols.push([x, z, h]);
    }
    lots[id] = { color: rec.color, cols };
  }

  const cells: Record<string, number[]> = {};
  for (const [key, arr] of Object.entries(o.cells as Record<string, unknown>)) {
    const m = /^(\d+),(\d+)$/.exec(key);
    if (!m) return null;
    const x = Number(m[1]);
    const z = Number(m[2]);
    if (key !== `${x},${z}` || !intIn(x, 0, GRID - 1) || !intIn(z, 0, GRID - 1)) return null;
    if (!Array.isArray(arr)) return null;
    const idxs: number[] = [];
    for (const i of arr) {
      if (!intIn(i, 0, limit - 1)) return null;
      idxs.push(i);
    }
    cells[key] = idxs;
  }
  return { version: 1, lots, cells };
}

// 盖房：地主在自己的建房地（lot）上放 Little City 方块。前后端共用；服务端以此裁决。
// 坐标用 Little City 的格子键：key = x | z << 6 | y << 12（x、z 在 0..47，y 向上）。
// 每块可盖的建房地由烘焙产物 maps/<slug>/build.json 描述（BuildSpec）；没有这个文件的小镇不能盖房。

/** 玩家能放的方块种类，以及每块要花的建材。拆掉退一半（向下取整）。 */
export const BUILD_COST: Record<string, Record<string, number>> = {
  house: { 'mat:wood': 2, 'mat:paper': 1 },
  tower: { 'mat:stone': 3 },
  wall: { 'mat:stone': 2 },
  stairs: { 'mat:stone': 1 },
  fence: { 'mat:wood': 1 },
};
export const BUILD_KINDS = Object.keys(BUILD_COST);
/** 能在上面再放方块、并且挡路的种类（fence 不挡路，上面也不能再放） */
export const SOLID_KINDS = new Set(['house', 'tower', 'wall', 'stairs']);
/** 地面以上最多几层（y 从列高 h 到 h + MAX_LAYERS - 1） */
export const MAX_LAYERS = 3;

export const cellKey = (x: number, y: number, z: number): number => x | (z << 6) | (y << 12);
export const cellXYZ = (k: number): { x: number; y: number; z: number } => ({ x: k & 63, y: k >> 12, z: (k >> 6) & 63 });

export const isBuildKind = (kind: unknown): kind is string => typeof kind === 'string' && Object.hasOwn(BUILD_COST, kind);
/** 拆掉退回的建材 */
export const refundOf = (kind: string): Record<string, number> =>
  Object.fromEntries(Object.entries(BUILD_COST[kind] ?? {}).map(([k, n]) => [k, Math.floor(n / 2)]).filter(([, n]) => (n as number) > 0));

/** 烘焙产物 maps/<slug>/build.json */
export interface BuildSpec {
  version: 1;
  /** 建房地 id（与地图 plots 层一致）→ 这块地的颜色（Little City 调色板 0..7，相邻地块不同）和它覆盖的 Little City 列 [x, z, 地面高度 h] */
  lots: Record<string, { color: number; cols: [number, number, number][] }>;
  /** "x,z" → 这根 Little City 列覆盖的 2D 格下标（row * 地图列数 + col）。只收建房地里的列。用于碰撞叠加 */
  cells: Record<string, number[]>;
}

/** 一块玩家方块。seq 在本镇内单调递增，各端按 seq 顺序重放 */
export interface BuildBlock { plot: string; cell: number; kind: string; color: number; rot: 0 | 1 | 2 | 3; style: number; seq: number }

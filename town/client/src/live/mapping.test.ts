import { describe, expect, it } from 'vitest';
import { faceToWorld, parseLive, pxToWorld, rectOutline, screenDirToPx, screenToWorldDir, worldToCell, type LiveData, type Vec3 } from './mapping';

/** 造一张 8x8、每格 32 像素的小图：世界 x = (col + 0.5) / 2，z = (row + 0.5) / 2（每 2D 格 = 0.5 个 Little City 格），高度 y */
function grid(f?: (c: number, r: number) => Vec3 | null): LiveData {
  const cols = 8, rows = 8, cells: (Vec3 | null)[] = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) cells.push(f ? f(c, r) : [(c + 0.5) / 2, 1.6, (r + 0.5) / 2]);
  return { version: 1, code: 'x', pose: { yaw: 0, pitch: 60, zoom: 1, target: [2, 0, 2] }, image: 256, tile: 32, cols, rows, cells };
}

describe('pxToWorld', () => {
  it('格子中心恰好等于该格的世界点', () => {
    const p = pxToWorld(grid(), 3 * 32 + 16, 2 * 32 + 16)!;
    expect(p[0]).toBeCloseTo(1.75); expect(p[2]).toBeCloseTo(1.25); expect(p[1]).toBeCloseTo(1.6);
  });
  it('两格中心之间做线性插值', () => {
    const p = pxToWorld(grid(), 3 * 32 + 32, 2 * 32 + 16)!; // 第 3、4 列中心的中点
    expect(p[0]).toBeCloseTo(2.0); expect(p[2]).toBeCloseTo(1.25);
  });
  it('高度不同时不跨高度插值：只信最近格子所在的高度', () => {
    const d = grid((c, r) => [(c + 0.5) / 2, c >= 4 ? 4.0 : 1.6, (r + 0.5) / 2]);
    const p = pxToWorld(d, 4 * 32 + 4, 40)!; // 靠近第 4 列（高）一侧
    expect(p[1]).toBeCloseTo(4.0);
    expect(p[0]).toBeCloseTo((4 + 0.5) / 2, 1); // 只用高处的格子，x 不会被低处的格子拉偏
  });
  it('周围四格没有数据时在两格内找最近的', () => {
    const d = grid((c, r) => (c === 5 && r === 5 ? [9, 1, 9] : null));
    expect(pxToWorld(d, 3 * 32 + 16, 3 * 32 + 16)).toEqual([9, 1, 9]);
    expect(pxToWorld(d, 0, 0)).toBeNull();
  });
  it('图外返回 null 而不是抛错', () => {
    expect(pxToWorld(grid(() => null), -500, 9999)).toBeNull();
  });
});

describe('worldToCell', () => {
  it('找最近的有数据的格子，并遵守最大距离', () => {
    const d = grid((c, r) => (c < 4 ? [(c + 0.5) / 2, 1.6, (r + 0.5) / 2] : null));
    expect(worldToCell(d, [0.26, 1.6, 0.26])).toBe(0);
    expect(worldToCell(d, [3.9, 1.6, 0.26])).toBe(3); // 最近的有数据格是第 3 列
    expect(worldToCell(d, [40, 1.6, 0.26], 2)).toBe(-1);
  });
});

describe('键盘方向', () => {
  it('yaw 0：上 = 世界 -z，右 = 世界 +x', () => {
    const up = screenToWorldDir(0, 0, -1), right = screenToWorldDir(0, 1, 0);
    expect(up[0]).toBeCloseTo(0); expect(up[1]).toBeCloseTo(-1);
    expect(right[0]).toBeCloseTo(1); expect(right[1]).toBeCloseTo(0);
  });
  it('相机转 90 度（朝西看）后，屏幕「上」是世界 -x', () => {
    const up = screenToWorldDir(90, 0, -1);
    expect(up[0]).toBeCloseTo(-1); expect(up[1]).toBeCloseTo(0);
  });
  it('平地上 screenDirToPx 就是世界方向（像素 xy = 世界 xz）', () => {
    const d = grid();
    const v = screenDirToPx(d, 100, 100, 90, 0, -1);
    expect(v[0]).toBeCloseTo(-1); expect(v[1]).toBeCloseTo(0);
    const diag = screenDirToPx(d, 100, 100, 0, 1, -1);
    expect(Math.hypot(...diag)).toBeCloseTo(1);
  });
  it('世界 z 方向被压缩（如俯角造成的非均匀映射）时，用雅可比矩阵换回像素方向', () => {
    // 假想 2D 的 y 方向每像素只对应世界 z 的一半：想往世界 -z 走，像素方向仍是 -y，想斜着走要多走 y
    const d = grid((c, r) => [(c + 0.5) / 2, 1.6, (r + 0.5) / 4]);
    const v = screenDirToPx(d, 100, 100, 0, 1, -1); // 世界方向 (1,-1)/√2
    expect(v[0]).toBeGreaterThan(0); expect(v[1]).toBeLessThan(0);
    expect(Math.abs(v[1])).toBeGreaterThan(Math.abs(v[0])); // y 方向要多走才能走到相同的世界距离
  });
  it('脚下没数据时退回名义方向，不会 NaN', () => {
    const v = screenDirToPx(grid(() => null), 100, 100, 0, 0, -1);
    expect(v[0]).toBeCloseTo(0); expect(v[1]).toBeCloseTo(-1);
  });
});

describe('其它', () => {
  it('faceToWorld 四个方向', () => {
    expect(faceToWorld(0)).toEqual([0, 1]); expect(faceToWorld(3)).toEqual([0, -1]);
    expect(faceToWorld(1)).toEqual([-1, 0]); expect(faceToWorld(2)).toEqual([1, 0]);
  });
  it('rectOutline 沿四边取点，缺数据的跳过', () => {
    const d = grid();
    expect(rectOutline(d, 32, 32, 64, 32).length).toBe(2 * 4 + 2 * 2); // 周长 6 格、步长 16 → 12 个点
    expect(rectOutline(grid(() => null), 32, 32, 64, 32)).toEqual([]);
  });
  it('parseLive 拒绝坏数据', () => {
    const d = grid();
    expect(parseLive(JSON.parse(JSON.stringify(d)))).not.toBeNull();
    expect(parseLive({ ...d, version: 2 })).toBeNull();
    expect(parseLive({ ...d, cells: d.cells.slice(1) })).toBeNull();
    expect(parseLive({ ...d, cells: [[1, 2], ...d.cells.slice(1)] })).toBeNull();
    expect(parseLive(null)).toBeNull();
  });
  it('parseLive 拒绝非正整数的尺寸和超出画面的网格', () => {
    const d = grid();
    // 负数相乘也能凑出正确的格子数，以前会放过
    expect(parseLive({ ...d, cols: -8, rows: -8 })).toBeNull();
    expect(parseLive({ ...d, cols: 2.5, rows: 25.6 })).toBeNull();
    expect(parseLive({ ...d, tile: 0 })).toBeNull();
    expect(parseLive({ ...d, image: 200 })).toBeNull(); // 8 格 × 32px = 256 > 200
  });
  it('脚下没有数据时兜底取最近格子：返回副本，改了不会弄坏原始数据', () => {
    const d = grid((c, r) => (c === 3 && r === 3 ? [9, 9, 9] : null));
    const p = pxToWorld(d, 1 * 32 + 16, 3 * 32 + 16)!; // 第 1 列周围都没数据，兜底找到 2 格外的第 3 列
    expect(p).toEqual([9, 9, 9]);
    p[0] = -1;
    expect(d.cells[3 * 8 + 3]).toEqual([9, 9, 9]);
  });
});

import { describe, expect, it } from 'vitest';
import { FOOT_DY, GROUP_MIN_DIST, GROUP_RADIUS, MAX_PER_GROUP, MAX_VIEW_ZONES, ZONE_PX } from '../../shared/protocol';
import type { ParsedMap } from '../../shared/tmj';
import {
  GroupSim, RateLimiter, diffVisible, nearestOpenCell, newMoveState, validateMove, zoneOf, zonesOfViewport,
} from '../src/sim';

/** 造一张 20×20 格（每格 32px）的空地图，可指定挡路格 */
function mkMap(blockedCells: [number, number][] = []): ParsedMap {
  const cols = 20, rows = 20;
  const blocked = new Uint8Array(cols * rows);
  for (const [c, r] of blockedCells) blocked[r * cols + c] = 1;
  return { cols, rows, tile: 32, blocked, entries: new Map(), exits: new Map(), silent: new Uint8Array(cols * rows), plots: [], props: {} };
}

describe('视野区块', () => {
  it('视口覆盖的区块集合正确，移动后进出用差集表示', () => {
    const a = zonesOfViewport([0, 0, ZONE_PX * 2 - 1, ZONE_PX - 1])!; // 2×1 个区块
    expect(a.size).toBe(2);
    expect(a.has(zoneOf(10, 10))).toBe(true);
    expect(a.has(zoneOf(ZONE_PX + 10, 10))).toBe(true);
    expect(a.has(zoneOf(ZONE_PX * 2 + 10, 10))).toBe(false);

    // 玩家在区块 1：先看得到，视口右移后看不到
    const p = zoneOf(ZONE_PX + 10, 10);
    const seen = new Set(a.has(p) ? ['p'] : []);
    const b = zonesOfViewport([ZONE_PX * 2, 0, ZONE_PX * 3 - 1, ZONE_PX - 1])!;
    const next = new Set(b.has(p) ? ['p'] : []);
    expect(diffVisible(seen, next)).toEqual({ enter: [], leave: ['p'] });
    expect(diffVisible(next, seen)).toEqual({ enter: ['p'], leave: [] });
  });

  it('超大视口被裁到 MAX_VIEW_ZONES × MAX_VIEW_ZONES', () => {
    const z = zonesOfViewport([0, 0, ZONE_PX * 100, ZONE_PX * 100])!;
    expect(z.size).toBe(MAX_VIEW_ZONES * MAX_VIEW_ZONES);
  });

  it('非法视口被忽略', () => {
    expect(zonesOfViewport(null)).toBeNull();
    expect(zonesOfViewport([0, 0, 1])).toBeNull();
    expect(zonesOfViewport([0, 0, NaN, 10])).toBeNull();
    expect(zonesOfViewport([0, 0, Infinity, 10])).toBeNull();
    expect(zonesOfViewport(['a', 0, 1, 1])).toBeNull();
    expect(zonesOfViewport([100, 100, 0, 0])).toBeNull();
  });
});

describe('移动校验', () => {
  const map = mkMap([[5, 5]]);

  it('正常步行通过', () => {
    const st = newMoveState(100, 100, 0);
    expect(validateMove(map, st, 130, 100, 200).ok).toBe(true); // 30px / 200ms = 150px/s
    expect(st.x).toBe(130);
  });

  it('超速被拒，状态不变', () => {
    const st = newMoveState(100, 100, 0);
    const v = validateMove(map, st, 500, 100, 100);
    expect(v).toEqual({ ok: false, reason: 'speed' });
    expect(st.x).toBe(100);
  });

  it('连发大量小步也跑不过速度上限', () => {
    const st = newMoveState(100, 100, 0);
    let x = 100, now = 0, rejected = 0;
    for (let i = 0; i < 200; i++) { // 每 1ms 前进 10px = 10000px/s
      now += 1;
      if (validateMove(map, st, x + 10, 100, now).ok) x += 10; else rejected++;
    }
    expect(x - 100).toBeLessThan(16 + 360 * 0.2 + 20);
    expect(rejected).toBeGreaterThan(100);
  });

  it('撞墙被拒（用脚下点 y+FOOT_DY 判断格子）', () => {
    const st = newMoveState(5 * 32 - 4, 5 * 32 + 10, 0);
    // 挡路格 (5,5)，脚下点 = (x, y + FOOT_DY)
    const v = validateMove(map, st, 5 * 32 + 8, 5 * 32 + 10, 500);
    expect(v).toEqual({ ok: false, reason: 'blocked' });
    expect(validateMove(map, st, 4 * 32 + 8, 5 * 32 + 10, 500).ok).toBe(true);
  });

  it('出界、非数字被拒', () => {
    const st = newMoveState(10, 10, 0);
    expect(validateMove(map, st, -50, 10, 1000).ok).toBe(false);
    expect(validateMove(map, st, NaN, 10, 1000)).toEqual({ ok: false, reason: 'shape' });
    expect(validateMove(map, st, '1', 10, 1000)).toEqual({ ok: false, reason: 'shape' });
  });

  it('底图能走、叠加挡住时也拒绝，状态不变', () => {
    const st = newMoveState(100, 100, 0);
    const x = 4 * 32 + 8, y = 5 * 32 + 10;
    const i = 5 * 20 + 4; // 脚下 (4, 5)
    expect(validateMove(map, st, x, y, 500).ok).toBe(true);
    const stuck = newMoveState(100, 100, 0);
    expect(validateMove(map, stuck, x, y, 500, new Set([i]))).toEqual({ ok: false, reason: 'blocked' });
    expect(stuck).toEqual(newMoveState(100, 100, 0));
  });

  it('最近的可走格绕开底图和叠加', () => {
    const extra = new Set([2 * 20 + 2]);
    expect(nearestOpenCell(map, extra, 2 * 20 + 2)).toBe(2 * 20 + 1);
    const walled = mkMap([[2, 1], [1, 2], [3, 2]]);
    expect(nearestOpenCell(walled, extra, 2 * 20 + 2)).toBe(3 * 20 + 2);
    expect(nearestOpenCell(map, undefined, 0)).toBe(0);
  });

  it('只穿过方块盖住的格找出口，不穿地图的墙（#24 F1）', () => {
    // 第 5 列是墙；房子盖住 2..4 列 × 9..11 行；人在 (4,10)。墙外 (6,10) 也是 1 步，但要留在本侧
    const wall = mkMap(Array.from({ length: 20 }, (_, r) => [5, r] as [number, number]));
    const house = new Set<number>();
    for (let r = 9; r <= 11; r++) for (let c = 2; c <= 4; c++) house.add(r * 20 + c);
    const dest = nearestOpenCell(wall, house, 10 * 20 + 4);
    expect(dest % 20).toBeLessThan(5);
    expect(house.has(dest)).toBe(false);
    expect(wall.blocked[dest]).toBe(0);
    // 方块也盖住了墙那一列：仍然不能从墙穿过去（#27 L3）
    const over = new Set(house);
    for (let r = 9; r <= 11; r++) over.add(r * 20 + 5);
    const dest2 = nearestOpenCell(wall, over, 10 * 20 + 4);
    expect(dest2 % 20).toBeLessThan(5);
    // 四面都是墙和方块、没有出口时返回 -1（调用方不动这个人）
    const boxed = mkMap([[0, 1], [1, 0]]);
    expect(nearestOpenCell(boxed, new Set([0]), 0)).toBe(-1);
  });
});

describe('成组', () => {
  it('两个静止的人靠近成组', () => {
    const g = new GroupSim();
    g.upsert('a', 100, 100, false, false);
    const d = g.upsert('b', 100 + GROUP_MIN_DIST, 100, false, false);
    expect(d.changed.length).toBe(1);
    expect(g.groupOf('a')).toBe(g.groupOf('b'));
    expect(g.groupOf('a')).not.toBeNull();
  });

  it('距离超过 GROUP_MIN_DIST 不成组', () => {
    const g = new GroupSim();
    g.upsert('a', 100, 100, false, false);
    g.upsert('b', 100 + GROUP_MIN_DIST + 1, 100, false, false);
    expect(g.groupOf('a')).toBeNull();
  });

  it('第 5 个人进不了满组', () => {
    const g = new GroupSim();
    const ids = ['a', 'b', 'c', 'd'];
    ids.forEach((id, i) => g.upsert(id, 200 + i * 10, 200, false, false));
    expect(g.membersOf(g.groupOf('a')!).length).toBe(MAX_PER_GROUP);
    const d = g.upsert('e', 215, 200, false, false);
    expect(g.groupOf('e')).toBeNull();
    expect(d.changed).toEqual([]);
    expect(g.membersOf(g.groupOf('a')!).length).toBe(MAX_PER_GROUP);
  });

  it('移动中的人不入组；停下后才入组', () => {
    const g = new GroupSim();
    g.upsert('a', 100, 100, false, false);
    g.upsert('b', 110, 100, true, false);
    expect(g.groupOf('a')).toBeNull();
    expect(g.groupOf('b')).toBeNull();
    g.upsert('b', 110, 100, false, false);
    expect(g.groupOf('b')).toBe(g.groupOf('a'));
    expect(g.groupOf('a')).not.toBeNull();
  });

  it('走远离组：只剩一人时组解散，双方都收到离组', () => {
    const g = new GroupSim();
    g.upsert('a', 100, 100, false, false);
    g.upsert('b', 110, 100, false, false);
    const d = g.upsert('b', 100 + 2 * GROUP_RADIUS + 20, 100, true, false);
    expect(g.groupOf('b')).toBeNull();
    expect(g.groupOf('a')).toBeNull();
    expect(g.groupCount()).toBe(0);
    expect(d.left.sort()).toEqual(['a', 'b']);
  });

  it('三人组走掉一人，其余两人仍在组里并收到成员更新', () => {
    const g = new GroupSim();
    g.upsert('a', 100, 100, false, false);
    g.upsert('b', 110, 100, false, false);
    g.upsert('c', 105, 110, false, false);
    expect(g.membersOf(g.groupOf('a')!).length).toBe(3);
    const d = g.upsert('c', 400, 400, true, false);
    expect(d.left).toEqual(['c']);
    expect(d.changed.length).toBe(1);
    expect(g.membersOf(g.groupOf('a')!).sort()).toEqual(['a', 'b']);
  });

  it('静音区的人不入组；入组后走进静音区会离组', () => {
    const g = new GroupSim();
    g.upsert('a', 100, 100, false, false);
    g.upsert('b', 110, 100, false, true); // b 在静音区
    expect(g.groupOf('a')).toBeNull();
    expect(g.groupOf('b')).toBeNull();
    g.upsert('b', 110, 100, false, false);
    expect(g.groupOf('a')).not.toBeNull();
    const d = g.upsert('b', 110, 100, false, true);
    expect(d.left.sort()).toEqual(['a', 'b']);
    expect(g.groupOf('a')).toBeNull();
  });

  it('加入已有组以质心为准（半径 GROUP_RADIUS）', () => {
    const g = new GroupSim();
    g.upsert('a', 100, 100, false, false);
    g.upsert('b', 110, 100, false, false);
    g.upsert('c', 105 + GROUP_RADIUS + 10, 100, false, false); // 离质心 58 > 48
    expect(g.groupOf('c')).toBeNull();
    g.upsert('c', 105 + GROUP_RADIUS - 10, 100, false, false);
    expect(g.groupOf('c')).toBe(g.groupOf('a'));
  });

  it('玩家下线：组解散，另一人收到离组', () => {
    const g = new GroupSim();
    g.upsert('a', 100, 100, false, false);
    g.upsert('b', 110, 100, false, false);
    const d = g.remove('b');
    expect(d.left).toEqual(['a']);
    expect(g.groupOf('a')).toBeNull();
    expect(g.groupCount()).toBe(0);
  });
});

describe('限流', () => {
  it('10 秒内最多 8 条，窗口滑过后恢复', () => {
    const r = new RateLimiter(8, 10_000);
    for (let i = 0; i < 8; i++) expect(r.allow(1000 + i)).toBe(true);
    expect(r.allow(2000)).toBe(false);
    expect(r.allow(10_500)).toBe(false); // 第一条是 1000，窗口 (500, 10500] 里仍有 8 条
    expect(r.allow(11_001)).toBe(true);  // 1000..1007 都已滑出
  });
});

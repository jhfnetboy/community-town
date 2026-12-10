import { describe, expect, it } from 'vitest';
import { cellKey, refundOf, type BuildBlock, type BuildSpec } from '../../shared/build';
import { blockedCells, checkErase, checkPlace, parseBuildSpec, type BuildReq } from '../src/build';
import { CodedError, giveItems, takeItems, type Balances } from '../src/market';

const UID = 'owner-1';
const SPEC: BuildSpec = {
  version: 1,
  lots: { 'plot-1': { color: 2, cols: [[3, 4, 2], [4, 4, 2]] } },
  cells: { '3,4': [10, 11], '4,4': [12, 12] },
};

function req(over: Partial<BuildReq> = {}): BuildReq {
  return { uid: UID, plot: 'plot-1', cell: cellKey(3, 2, 4), kind: 'house', ...over };
}

function blk(over: Partial<BuildBlock> = {}): BuildBlock {
  return { plot: 'plot-1', cell: cellKey(3, 2, 4), kind: 'house', color: 2, rot: 0, style: 1, seq: 1, ...over };
}

describe('checkPlace', () => {
  it('地面上放房子，颜色跟地块走，别人的朝向被丢掉', () => {
    const blocks: BuildBlock[] = [];
    const d = checkPlace(SPEC, blocks, req({ rot: 2, style: 6 }), UID);
    expect(d).toEqual({ ok: true, plot: 'plot-1', cell: cellKey(3, 2, 4), kind: 'house', color: 2, rot: 0, style: 6 });
    expect(blocks).toEqual([]);
  });

  it('没开盖房、地不在表里、不是地主、种类不对，各有一句', () => {
    expect(checkPlace(null, [], req(), UID)).toEqual({ ok: false, text: '这个小镇还不能盖房' });
    expect(checkPlace(SPEC, [], req({ plot: 'plot-9' }), UID)).toEqual({ ok: false, text: '这块地不能盖房' });
    expect(checkPlace(SPEC, [], req({ plot: 'constructor' }), UID)).toEqual({ ok: false, text: '这块地不能盖房' });
    expect(checkPlace(SPEC, [], req({ plot: 'toString' }), UID)).toEqual({ ok: false, text: '这块地不能盖房' });
    expect(checkPlace(SPEC, [], req(), null)).toEqual({ ok: false, text: '这块地不是你的' });
    expect(checkPlace(SPEC, [], req({ uid: 'other' }), UID)).toEqual({ ok: false, text: '这块地不是你的' });
    expect(checkPlace(SPEC, [], req({ kind: 'tree' }), UID)).toEqual({ ok: false, text: '不能放这种方块' });
    expect(checkPlace(SPEC, [], req({ kind: undefined }), UID)).toEqual({ ok: false, text: '不能放这种方块' });
    expect(checkPlace(SPEC, [], req({ kind: 'auto' }), UID)).toEqual({ ok: false, text: '不能放这种方块' });
  });

  it('格子不在这块地、高度越界、格子不是整数，都放不了', () => {
    expect(checkPlace(SPEC, [], req({ cell: cellKey(9, 2, 4) }), UID)).toEqual({ ok: false, text: '这里放不了' });
    expect(checkPlace(SPEC, [], req({ cell: cellKey(3, 1, 4) }), UID)).toEqual({ ok: false, text: '这里放不了' });
    expect(checkPlace(SPEC, [], req({ cell: cellKey(3, 5, 4) }), UID)).toEqual({ ok: false, text: '这里放不了' });
    expect(checkPlace(SPEC, [], req({ cell: 1.5 }), UID)).toEqual({ ok: false, text: '这里放不了' });
    expect(checkPlace(SPEC, [], req({ cell: -1 }), UID)).toEqual({ ok: false, text: '这里放不了' });
  });

  it('格子已经有方块就拒绝，实心方块上可以再放，栅栏上不行', () => {
    const ground = blk();
    expect(checkPlace(SPEC, [ground], req(), UID)).toEqual({ ok: false, text: '这里已经有方块了' });
    const up = checkPlace(SPEC, [ground], req({ cell: cellKey(3, 3, 4), kind: 'tower' }), UID);
    expect(up.ok).toBe(true);
    if (up.ok) expect(up).toMatchObject({ kind: 'tower', color: 2, rot: 0, style: 0 });
    const fence = blk({ kind: 'fence', style: 0 });
    expect(checkPlace(SPEC, [fence], req({ cell: cellKey(3, 3, 4), kind: 'wall' }), UID)).toEqual({ ok: false, text: '这里放不了' });
    const foreign = blk({ plot: 'plot-9' });
    expect(checkPlace(SPEC, [foreign], req({ cell: cellKey(3, 3, 4) }), UID)).toEqual({ ok: false, text: '这里放不了' });
    expect(checkPlace(SPEC, [], req({ cell: cellKey(3, 3, 4) }), UID)).toEqual({ ok: false, text: '这里放不了' });
  });

  it('楼梯朝向 0..3，房子样式 0..6，别的种类把朝向和样式清成 0', () => {
    expect(checkPlace(SPEC, [], req({ kind: 'stairs', rot: 4 }), UID)).toEqual({ ok: false, text: '这里放不了' });
    const stairs = checkPlace(SPEC, [], req({ kind: 'stairs', rot: 3, style: 6 }), UID);
    expect(stairs).toMatchObject({ ok: true, kind: 'stairs', rot: 3, style: 0 });
    const omitted = checkPlace(SPEC, [], req({ kind: 'stairs' }), UID);
    expect(omitted).toMatchObject({ ok: true, rot: 0, style: 0 });
    expect(checkPlace(SPEC, [], req({ kind: 'house', style: 7 }), UID)).toEqual({ ok: false, text: '这里放不了' });
    expect(checkPlace(SPEC, [], req({ kind: 'house', style: 0 }), UID)).toMatchObject({ ok: true, rot: 0, style: 0 });
    expect(checkPlace(SPEC, [], req({ kind: 'wall', rot: 2, style: 4 }), UID)).toMatchObject({ ok: true, rot: 0, style: 0 });
    expect(checkPlace(SPEC, [], req({ kind: 'fence', rot: 1, style: 1 }), UID)).toMatchObject({ ok: true, kind: 'fence', rot: 0, style: 0 });
  });

  it('同一列最多三层，第三层要压在实心方块上', () => {
    const a = blk({ cell: cellKey(3, 2, 4), seq: 1 });
    const b = blk({ cell: cellKey(3, 3, 4), seq: 2 });
    const top = checkPlace(SPEC, [a, b], req({ cell: cellKey(3, 4, 4) }), UID);
    expect(top.ok).toBe(true);
    expect(checkPlace(SPEC, [a, b, blk({ cell: cellKey(3, 4, 4), seq: 3 })], req({ cell: cellKey(3, 5, 4) }), UID)).toEqual({ ok: false, text: '这里放不了' });
  });

  it('不超过 Little City 的高度上限 63', () => {
    const high: BuildSpec = { ...SPEC, lots: { 'plot-1': { color: 2, cols: [[3, 4, 62]] } } };
    const g = blk({ cell: cellKey(3, 62, 4), seq: 1 });
    const m = blk({ cell: cellKey(3, 63, 4), seq: 2 });
    expect(checkPlace(high, [g], req({ cell: cellKey(3, 63, 4) }), UID).ok).toBe(true);
    expect(checkPlace(high, [g, m], req({ cell: cellKey(3, 64, 4) }), UID)).toEqual({ ok: false, text: '这里放不了' });
  });
});

describe('checkErase', () => {
  it('拆掉本列最上面一块', () => {
    const top = blk({ cell: cellKey(3, 3, 4), seq: 2 });
    const d = checkErase(SPEC, [blk(), top], req({ cell: top.cell }), UID);
    expect(d).toEqual({ ok: true, block: top });
  });

  it('没开盖房、不是这块地、不是地主、没有方块、上面还有，都拒绝', () => {
    const ground = blk();
    const top = blk({ cell: cellKey(3, 3, 4), seq: 2 });
    expect(checkErase(null, [ground], req(), UID)).toEqual({ ok: false, text: '这个小镇还不能盖房' });
    expect(checkErase(SPEC, [ground], req({ plot: 'plot-9' }), UID)).toEqual({ ok: false, text: '这块地不能盖房' });
    expect(checkErase(SPEC, [ground], req({ uid: 'other' }), UID)).toEqual({ ok: false, text: '这块地不是你的' });
    expect(checkErase(SPEC, [], req(), UID)).toEqual({ ok: false, text: '这里没有方块' });
    expect(checkErase(SPEC, [blk({ plot: 'plot-9' })], req(), UID)).toEqual({ ok: false, text: '这里没有方块' });
    expect(checkErase(SPEC, [ground], req({ cell: 1.5 }), UID)).toEqual({ ok: false, text: '这里没有方块' });
    expect(checkErase(SPEC, [ground, top], req({ cell: ground.cell }), UID)).toEqual({ ok: false, text: '上面还有方块' });
    const otherAbove = blk({ plot: 'plot-9', cell: cellKey(3, 3, 4), seq: 8 });
    expect(checkErase(SPEC, [ground, otherAbove], req(), UID)).toEqual({ ok: false, text: '上面还有方块' });
  });
});

describe('blockedCells', () => {
  it('实心方块的列并进 2D 格，栅栏不算，重复下标只留一个', () => {
    const house = blk();
    const fence = blk({ cell: cellKey(4, 2, 4), kind: 'fence', seq: 2 });
    expect(blockedCells(SPEC, [fence])).toEqual(new Set());
    expect(blockedCells(SPEC, [house, fence])).toEqual(new Set([10, 11]));
    const tower = blk({ cell: cellKey(4, 2, 4), kind: 'tower', seq: 3 });
    expect(blockedCells(SPEC, [house, tower])).toEqual(new Set([10, 11, 12]));
  });

  it('列没有登记 2D 格时不挡路', () => {
    const spec: BuildSpec = { ...SPEC, cells: {} };
    expect(blockedCells(spec, [blk({ kind: 'wall' })]).size).toBe(0);
  });
});

describe('refundOf', () => {
  it('退一半，向下取整，退成 0 的不出现', () => {
    expect(refundOf('house')).toEqual({ 'mat:wood': 1 });
    expect(refundOf('tower')).toEqual({ 'mat:stone': 1 });
    expect(refundOf('wall')).toEqual({ 'mat:stone': 1 });
    expect(refundOf('stairs')).toEqual({});
    expect(refundOf('fence')).toEqual({});
    expect(refundOf('tree')).toEqual({});
  });
});

describe('parseBuildSpec', () => {
  const map = { cols: 8, rows: 8 };
  const ok = {
    version: 1,
    lots: { 'plot-1': { color: 7, cols: [[0, 0, 0], [47, 47, 63]] } },
    cells: { '0,0': [0, 63], '47,47': [] },
  };

  it('合法的留下，字段越界整份作废', () => {
    expect(parseBuildSpec(ok, map.cols, map.rows)).toEqual(ok);
    expect(parseBuildSpec({ ...ok, version: 2 }, map.cols, map.rows)).toBeNull();
    expect(parseBuildSpec({ ...ok, lots: { a: { color: 8, cols: [[0, 0, 0]] } } }, map.cols, map.rows)).toBeNull();
    expect(parseBuildSpec({ ...ok, lots: { a: { color: 1, cols: [[48, 0, 0]] } } }, map.cols, map.rows)).toBeNull();
    expect(parseBuildSpec({ ...ok, lots: { a: { color: 1, cols: [[0, 0, 64]] } } }, map.cols, map.rows)).toBeNull();
    expect(parseBuildSpec({ ...ok, lots: { a: { color: 1, cols: [[1, 2, 3], [1, 2, 4]] } } }, map.cols, map.rows)).toBeNull();
    expect(parseBuildSpec({ ...ok, cells: { '0,0': [64] } }, map.cols, map.rows)).toBeNull();
    expect(parseBuildSpec({ ...ok, cells: { '0,0': [-1] } }, map.cols, map.rows)).toBeNull();
    expect(parseBuildSpec({ ...ok, cells: { '01,0': [0] } }, map.cols, map.rows)).toBeNull();
    expect(parseBuildSpec(null, map.cols, map.rows)).toBeNull();
    expect(parseBuildSpec([], map.cols, map.rows)).toBeNull();
  });

  it('同一列被两块地声明就整份作废（#23 N2）', () => {
    const two = { ...ok, lots: { a: { color: 1, cols: [[3, 4, 2]] }, b: { color: 2, cols: [[3, 4, 3]] } } };
    expect(parseBuildSpec(two, map.cols, map.rows)).toBeNull();
    const apart = { ...ok, lots: { a: { color: 1, cols: [[3, 4, 2]] }, b: { color: 2, cols: [[5, 4, 3]] } } };
    expect(parseBuildSpec(apart, map.cols, map.rows)?.lots.b?.cols).toEqual([[5, 4, 3]]);
  });
});

describe('takeItems / giveItems', () => {
  const reason = 'build:little-town:plot-1';

  it('全部够才扣，不够时入参和余额都不动', () => {
    const start: Balances = { ann: { 'mat:wood': 2, 'mat:paper': 1, 'mat:stone': 1 } };
    const paid = takeItems(start, 'ann', { 'mat:wood': 2, 'mat:paper': 1 }, reason);
    expect(paid.ok).toBe(true);
    if (!paid.ok) return;
    expect(start).toEqual({ ann: { 'mat:wood': 2, 'mat:paper': 1, 'mat:stone': 1 } });
    expect(paid.inventory.ann).toEqual({ 'mat:stone': 1 });
    expect(paid.ledger).toEqual([
      { uid: 'ann', item: 'mat:wood', delta: -2, reason },
      { uid: 'ann', item: 'mat:paper', delta: -1, reason },
    ]);

    const short: Balances = { ann: { 'mat:wood': 2 } };
    const denied = takeItems(short, 'ann', { 'mat:wood': 2, 'mat:paper': 1 }, reason);
    expect(denied).toEqual({ ok: false, code: 'conflict', message: '数量不够' });
    expect(short).toEqual({ ann: { 'mat:wood': 2 } });
  });

  it('空对象不记账；数量不合法抛错', () => {
    const start: Balances = { ann: { 'mat:wood': 1 } };
    expect(takeItems(start, 'ann', {}, reason)).toEqual({ ok: true, inventory: start, ledger: [] });
    expect(giveItems(start, 'ann', {}, 'bad reason')).toEqual({ inventory: start, ledger: [] });
    expect(() => takeItems(start, 'ann', { 'mat:wood': 0 }, reason)).toThrow(CodedError);
    expect(start).toEqual({ ann: { 'mat:wood': 1 } });
  });

  it('原型上的名字不是物品（#23 N1）', () => {
    const start: Balances = { ann: {} };
    for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(() => takeItems(start, 'ann', { [name]: 3 }, reason)).toThrow(CodedError);
      expect(() => giveItems(start, 'ann', { [name]: 3 }, 'unbuild:little-town:plot-1')).toThrow(CodedError);
    }
    expect(start).toEqual({ ann: {} });
  });

  it('一次加回多种，不改入参', () => {
    const start: Balances = { ann: { 'mat:stone': 1 } };
    const back = giveItems(start, 'ann', { 'mat:wood': 1, 'mat:stone': 1 }, 'unbuild:little-town:plot-1');
    expect(start).toEqual({ ann: { 'mat:stone': 1 } });
    expect(back.inventory.ann).toEqual({ 'mat:stone': 2, 'mat:wood': 1 });
    expect(back.ledger.map((row) => row.delta)).toEqual([1, 1]);
  });
});

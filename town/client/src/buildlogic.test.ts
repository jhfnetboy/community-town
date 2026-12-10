import { describe, expect, it } from 'vitest';
import { cellKey, type BuildBlock, type BuildSpec } from '../../shared/build';
import { blockedByBuild, eraseFrom, layoutLot, loadBlocks, lowestPlaceY, mergeBlocked, placeEdit, placeInto, syncTable } from './buildlogic';

function blk(over: Partial<BuildBlock> & Pick<BuildBlock, 'cell' | 'seq'>): BuildBlock {
  return { plot: 'plot-1', kind: 'house', color: 2, rot: 0, style: 0, ...over };
}

const spec: BuildSpec = {
  version: 1,
  lots: { 'plot-1': { color: 2, cols: [[1, 2, 3], [2, 2, 3], [1, 3, 3]] } },
  cells: { '1,2': [10, 11], '2,2': [12], '1,3': [20] },
};

describe('方块表', () => {
  it('按 seq 升序，同一格留 seq 大的', () => {
    const table = loadBlocks([
      blk({ cell: 1, seq: 2, kind: 'wall' }),
      blk({ cell: 1, seq: 1, kind: 'house' }),
      blk({ cell: 2, seq: 3, kind: 'fence' }),
    ]);
    expect(table.get(1)?.kind).toBe('wall');
    expect(table.get(2)?.kind).toBe('fence');
    expect([...table.keys()]).toEqual([1, 2]);
  });

  it('欢迎包换成新表：新增放、消失拆、换种类先拆再放', () => {
    const prev = loadBlocks([
      blk({ cell: 1, seq: 1, kind: 'house' }),
      blk({ cell: 2, seq: 2, kind: 'fence' }),
    ]);
    const { table, edits } = syncTable(prev, [
      blk({ cell: 1, seq: 1, kind: 'tower' }),
      blk({ cell: 3, seq: 4, kind: 'wall' }),
    ]);
    expect(table.has(2)).toBe(false);
    expect(table.get(1)?.kind).toBe('tower');
    expect(edits.map((e) => e.type === 'eraseBlock' ? `x${e.cell}` : `p${e.cell}:${e.kind}`)).toEqual(['x2', 'x1', 'p1:tower', 'p3:wall']);
  });

  it('bd 放入，bx 拆掉', () => {
    const placed = placeInto(new Map(), blk({ cell: 5, seq: 1 }));
    expect(placed.table.get(5)?.kind).toBe('house');
    expect(placed.edits).toEqual([placeEdit(blk({ cell: 5, seq: 1 }))]);
    const gone = eraseFrom(placed.table, 5);
    expect(gone.table.has(5)).toBe(false);
    expect(gone.edits).toEqual([{ type: 'eraseBlock', cell: 5 }]);
  });
});

describe('最低可放的 y', () => {
  it('空列放在地面', () => {
    expect(lowestPlaceY(3, [])).toEqual({ ok: true, y: 3 });
  });
  it('实心块上面再放一层，三层放满就拒绝', () => {
    expect(lowestPlaceY(3, [{ y: 3, kind: 'house' }])).toEqual({ ok: true, y: 4 });
    expect(lowestPlaceY(3, [{ y: 3, kind: 'house' }, { y: 4, kind: 'wall' }])).toEqual({ ok: true, y: 5 });
    expect(lowestPlaceY(3, [{ y: 3, kind: 'house' }, { y: 5, kind: 'stairs' }, { y: 4, kind: 'tower' }])).toEqual({ ok: false, reason: 'full' });
  });
  it('最上面是栅栏就不能再叠', () => {
    expect(lowestPlaceY(3, [{ y: 3, kind: 'fence' }])).toEqual({ ok: false, reason: 'nosupport' });
    expect(lowestPlaceY(3, [{ y: 3, kind: 'house' }, { y: 4, kind: 'fence' }])).toEqual({ ok: false, reason: 'nosupport' });
  });
});

describe('挡住的格子', () => {
  it('实心方块挡住该列的 2D 格，栅栏不挡，表里没有的列忽略', () => {
    const blocks = [
      blk({ cell: cellKey(1, 0, 2), seq: 1, kind: 'house' }),
      blk({ cell: cellKey(2, 1, 2), seq: 2, kind: 'fence' }),
      blk({ cell: cellKey(9, 0, 9), seq: 3, kind: 'tower' }),
    ];
    expect(blockedByBuild(spec, blocks)).toEqual([10, 11]);
  });
  it('和底图合并，不改原来的数组', () => {
    const base = new Uint8Array([0, 0, 1]);
    const merged = mergeBlocked(base, [1, 9, -1]);
    expect([...merged]).toEqual([0, 1, 1]);
    expect([...base]).toEqual([0, 0, 1]);
  });
});

describe('顶视网格', () => {
  it('按 x、z 排，显示层数和最上面一块', () => {
    const blocks = [
      blk({ cell: cellKey(1, 3, 2), seq: 1, kind: 'house' }),
      blk({ cell: cellKey(1, 4, 2), seq: 2, kind: 'tower' }),
    ];
    const lay = layoutLot(spec.lots['plot-1']!.cols, blocks);
    expect(lay && [lay.nx, lay.nz]).toEqual([2, 2]);
    expect(lay!.grid[0]![0]).toMatchObject({ x: 1, z: 2, h: 3, layers: 2, place: { ok: true, y: 5 } });
    expect(lay!.grid[0]![0]!.top?.kind).toBe('tower');
    expect(lay!.grid[0]![1]).toMatchObject({ x: 2, z: 2, layers: 0, top: null, place: { ok: true, y: 3 } });
    expect(lay!.grid[1]![1]).toBeNull();
  });
});

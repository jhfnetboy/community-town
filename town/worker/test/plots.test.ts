import { describe, expect, it } from 'vitest';
import { CROPS, PLOT_PRICE, plotCost } from '../../shared/items';
import { parseTmj, type Tmj } from '../../shared/tmj';

describe('plotCost', () => {
  it('金币就是地价', () => {
    expect(PLOT_PRICE).toEqual({ garden: 30, lot: 100 });
    expect(plotCost('garden', 'coin')).toEqual({ item: 'coin', qty: 30 });
    expect(plotCost('lot', 'coin')).toEqual({ item: 'coin', qty: 100 });
  });

  it('作物按收购价向上取整', () => {
    expect(plotCost('garden', 'crop:tulip')).toEqual({ item: 'crop:tulip', qty: 10 });
    expect(plotCost('lot', 'crop:pumpkin')).toEqual({ item: 'crop:pumpkin', qty: 9 });
    for (const c of Object.values(CROPS)) {
      expect(plotCost('garden', `crop:${c.id}`)).toEqual({ item: `crop:${c.id}`, qty: Math.ceil(30 / c.sellPrice) });
      expect(plotCost('lot', `crop:${c.id}`)).toEqual({ item: `crop:${c.id}`, qty: Math.ceil(100 / c.sellPrice) });
    }
  });

  it('商店、未知地、种子和没有收购价的物品不能付', () => {
    for (const kind of ['shop', 'house', '']) {
      expect(plotCost(kind, 'coin')).toBeNull();
      expect(plotCost(kind, 'crop:tulip')).toBeNull();
    }
    for (const pay of ['seed:tulip', 'seed:pumpkin', 'fertilizer', 'stone:jade', 'coin ', 'tulip', 'crop:wheat', 'crop:', 'gold']) {
      expect(plotCost('garden', pay)).toBeNull();
      expect(plotCost('lot', pay)).toBeNull();
    }
  });
});

function mapWith(kind?: string): Tmj {
  return {
    width: 2, height: 2, tilewidth: 32, tileheight: 32, layers: [{
      name: 'plots', type: 'objectgroup',
      objects: [{
        id: 1, name: 'plot-1', x: 0, y: 0, width: 64, height: 64,
        properties: kind === undefined ? [] : [{ name: 'kind', type: 'string', value: kind }],
      }],
    }],
    tilesets: [],
  };
}

describe('parseTmj 地块种类', () => {
  it('lot 认成建房地，shop 照旧，其他一律菜地', () => {
    expect(parseTmj(mapWith('lot')).plots[0]?.kind).toBe('lot');
    expect(parseTmj(mapWith('shop')).plots[0]?.kind).toBe('shop');
    expect(parseTmj(mapWith('garden')).plots[0]?.kind).toBe('garden');
    expect(parseTmj(mapWith('nope')).plots[0]?.kind).toBe('garden');
    expect(parseTmj(mapWith()).plots[0]?.kind).toBe('garden');
  });
});

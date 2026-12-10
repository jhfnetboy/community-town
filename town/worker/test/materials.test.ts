import { describe, expect, it } from 'vitest';
import { materialPrice, plotCost, sellPriceOf } from '../../shared/items';
import { CodedError, buyFromStation, checkMove, ledgerReason, type Balances } from '../src/market';

const ANN = 'ann';

describe('materialPrice', () => {
  it('特产 4，别的镇和社区镇 8，不是建材则 null', () => {
    expect(materialPrice('mat:stone', 'little-town')).toBe(4);
    expect(materialPrice('mat:wood', 'pixel-island')).toBe(4);
    expect(materialPrice('mat:paper', 'paper-island')).toBe(4);
    expect(materialPrice('mat:stone', 'pixel-island')).toBe(8);
    expect(materialPrice('mat:wood', 'little-town')).toBe(8);
    expect(materialPrice('mat:paper', 'my-community')).toBe(8);
    expect(materialPrice('mat:stone', 'my-community')).toBe(8);
    expect(materialPrice('coin', 'little-town')).toBeNull();
    expect(materialPrice('stone:granite', 'little-town')).toBeNull();
    expect(materialPrice('crop:tulip', 'little-town')).toBeNull();
  });

  it('原型上的属性名不算建材', () => {
    for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(materialPrice(name, 'little-town')).toBeNull();
      expect(() => buyFromStation({ [ANN]: { coin: 100 } }, ANN, name, 1, 8)).toThrow(CodedError);
    }
  });
});

describe('buyFromStation', () => {
  it('扣金币、加建材，两条账都是 mat，不改入参', () => {
    const start: Balances = { [ANN]: { coin: 50, 'seed:tulip': 1 } };
    const bought = buyFromStation(start, ANN, 'mat:stone', 10, 4);
    expect(bought.ok).toBe(true);
    if (!bought.ok) return;
    expect(start).toEqual({ [ANN]: { coin: 50, 'seed:tulip': 1 } });
    expect(bought.inventory[ANN]).toEqual({ coin: 10, 'seed:tulip': 1, 'mat:stone': 10 });
    expect(bought.ledger).toEqual([
      { uid: ANN, item: 'coin', delta: -40, reason: 'mat' },
      { uid: ANN, item: 'mat:stone', delta: 10, reason: 'mat' },
    ]);
  });

  it('金币不够时余额和入参都不变', () => {
    const start: Balances = { [ANN]: { coin: 10 } };
    const bought = buyFromStation(start, ANN, 'mat:wood', 2, 8);
    expect(bought.ok).toBe(false);
    if (!bought.ok) {
      expect(bought.code).toBe('conflict');
      expect(bought.message).toBe('金币不够');
    }
    expect(start).toEqual({ [ANN]: { coin: 10 } });
  });

  it('数量 0、100、小数、负数都拒绝', () => {
    const start: Balances = { [ANN]: { coin: 10_000 } };
    for (const qty of [0, 100, 1.5, -1]) {
      expect(() => buyFromStation(start, ANN, 'mat:paper', qty, 8)).toThrow(CodedError);
      try {
        buyFromStation(start, ANN, 'mat:paper', qty, 8);
      } catch (error) {
        expect((error as CodedError).code).toBe('bad_request');
        expect((error as CodedError).message).toContain('数量要是 1 到 99 的整数');
      }
    }
    expect(start).toEqual({ [ANN]: { coin: 10_000 } });
  });

  it('单价不是正整数、用户 id 不合法都拒绝', () => {
    const start: Balances = { [ANN]: { coin: 10_000 } };
    for (const price of [0, -4, 1.5, Number.NaN]) {
      expect(() => buyFromStation(start, ANN, 'mat:stone', 1, price)).toThrow('单价不合法');
    }
    expect(() => buyFromStation(start, '', 'mat:stone', 1, 8)).toThrow('用户 id 不合法');
    expect(start).toEqual({ [ANN]: { coin: 10_000 } });
  });

  it('落库用的账本原因带小镇，并且过校验', () => {
    const reason = ledgerReason('mat', 'little-town', 'mat:stone');
    expect(reason).toBe('mat:little-town:mat:stone');
    expect(() => checkMove(ANN, 'coin', 40, reason)).not.toThrow();
  });
});

describe('建材不能卖、也不能买地', () => {
  it('sellPriceOf 对建材是 null', () => {
    expect(sellPriceOf('mat:stone')).toBeNull();
    expect(sellPriceOf('mat:wood')).toBeNull();
    expect(sellPriceOf('mat:paper')).toBeNull();
  });
  it('plotCost 不接受建材', () => {
    expect(plotCost('lot', 'mat:stone')).toBeNull();
    expect(plotCost('garden', 'mat:wood')).toBeNull();
  });
});

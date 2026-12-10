import { describe, expect, it } from 'vitest';
import { CROPS, SEED_PRICE, stationPrice } from '../../shared/items';
import { CodedError, buyFromStation, checkMove, ledgerReason, type Balances } from '../src/market';

const ANN = 'ann';

describe('stationPrice', () => {
  it('已知种子有价，作物、金币和原型名没有价', () => {
    expect(stationPrice('seed:tulip', 'little-town')).toBe(SEED_PRICE.tulip);
    expect(stationPrice('seed:carrot', 'pixel-island')).toBe(SEED_PRICE.carrot);
    expect(stationPrice('seed:sunflower', 'my-community')).toBe(SEED_PRICE.sunflower);
    expect(stationPrice('seed:strawberry', 'little-town')).toBe(SEED_PRICE.strawberry);
    expect(stationPrice('seed:rose', 'little-town')).toBe(SEED_PRICE.rose);
    expect(stationPrice('seed:pumpkin', 'little-town')).toBe(SEED_PRICE.pumpkin);
    expect(stationPrice('mat:stone', 'little-town')).toBe(4);
    expect(stationPrice('seed:constructor', 'little-town')).toBeNull();
    expect(stationPrice('crop:tulip', 'little-town')).toBeNull();
    expect(stationPrice('coin', 'little-town')).toBeNull();
  });

  it('种子价低于普通产量 × 收购价', () => {
    for (const crop of Object.values(CROPS)) {
      const price = stationPrice(`seed:${crop.id}`, 'little-town');
      expect(price, crop.id).toBeTypeOf('number');
      expect(price!, crop.id).toBeLessThan(crop.yield * crop.sellPrice);
    }
  });

  it('种子的账本原因能通过校验', () => {
    const reason = ledgerReason('seed', 'little-town', 'tulip');
    expect(reason).toBe('seed:little-town:tulip');
    expect(() => checkMove(ANN, 'coin', 4, reason)).not.toThrow();
  });
});

describe('buyFromStation 买种子', () => {
  it('扣金币、加种子，不改入参', () => {
    const start: Balances = { [ANN]: { coin: 50, 'seed:tulip': 1 } };
    const bought = buyFromStation(start, ANN, 'seed:tulip', 5, SEED_PRICE.tulip);
    expect(bought.ok).toBe(true);
    if (!bought.ok) return;
    expect(start).toEqual({ [ANN]: { coin: 50, 'seed:tulip': 1 } });
    expect(bought.inventory[ANN]).toEqual({ coin: 40, 'seed:tulip': 6 });
    expect(bought.ledger).toEqual([
      { uid: ANN, item: 'coin', delta: -10, reason: 'mat' },
      { uid: ANN, item: 'seed:tulip', delta: 5, reason: 'mat' },
    ]);
  });

  it('金币不够时返回 conflict，余额不动', () => {
    const start: Balances = { [ANN]: { coin: 10, 'seed:pumpkin': 1 } };
    const bought = buyFromStation(start, ANN, 'seed:pumpkin', 5, SEED_PRICE.pumpkin);
    expect(bought.ok).toBe(false);
    if (!bought.ok) {
      expect(bought.code).toBe('conflict');
      expect(bought.message).toBe('金币不够');
    }
    expect(start).toEqual({ [ANN]: { coin: 10, 'seed:pumpkin': 1 } });
  });

  it('seed:constructor 买不了', () => {
    const start: Balances = { [ANN]: { coin: 100 } };
    expect(() => buyFromStation(start, ANN, 'seed:constructor', 1, 2)).toThrow(CodedError);
    try {
      buyFromStation(start, ANN, 'seed:constructor', 1, 2);
    } catch (error) {
      expect((error as CodedError).message).toContain('收购站不卖这个');
    }
    expect(start).toEqual({ [ANN]: { coin: 100 } });
  });
});

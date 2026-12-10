import { describe, expect, it } from 'vitest';
import { STARTER_KIT } from '../../shared/items';
import {
  CodedError, checkMove, grant, ledgerReason, sellToStation,
  type Balances, type LedgerEntry,
} from '../src/market';

const ANN = 'ann';

function must<T extends { ok: true; inventory: Balances; ledger: LedgerEntry[] }>(result: T | { ok: false }): T {
  if (!result.ok) throw new Error('这步应该成功');
  return result;
}

describe('收购站', () => {
  it('卖掉收获物，扣作物、加金币，两条账都是 sell', () => {
    const start: Balances = { [ANN]: { 'crop:tulip': 5, coin: 10 } };
    const sold = must(sellToStation(start, ANN, 'crop:tulip', 2));
    expect(start).toEqual({ [ANN]: { 'crop:tulip': 5, coin: 10 } });
    expect(sold.inventory[ANN]).toEqual({ 'crop:tulip': 3, coin: 16 });
    expect(sold.ledger).toEqual([
      { uid: ANN, item: 'crop:tulip', delta: -2, reason: 'sell' },
      { uid: ANN, item: 'coin', delta: 6, reason: 'sell' },
    ]);
  });

  it('数量不够时余额和入参都不变', () => {
    const start: Balances = { [ANN]: { 'crop:pumpkin': 1 } };
    const sold = sellToStation(start, ANN, 'crop:pumpkin', 2);
    expect(sold.ok).toBe(false);
    if (!sold.ok) {
      expect(sold.code).toBe('conflict');
      expect(sold.message).toBe('数量不够');
    }
    expect(start).toEqual({ [ANN]: { 'crop:pumpkin': 1 } });
  });

  it('种子、金币、石头和未知物品都不收', () => {
    const start: Balances = { [ANN]: { 'seed:tulip': 3, coin: 9, 'stone:jade': 1, fertilizer: 1 } };
    for (const item of ['seed:tulip', 'coin', 'stone:jade', 'fertilizer', 'gold', 'crop:wheat', 'tulip']) {
      expect(() => sellToStation(start, ANN, item, 1)).toThrow(CodedError);
      try {
        sellToStation(start, ANN, item, 1);
      } catch (error) {
        expect(error).toBeInstanceOf(CodedError);
        expect((error as CodedError).code).toBe('bad_request');
        expect((error as CodedError).message).toContain('收购站只收收获物');
      }
    }
    expect(start).toEqual({ [ANN]: { 'seed:tulip': 3, coin: 9, 'stone:jade': 1, fertilizer: 1 } });
  });

  it('数量只接受 1 到 999 的整数', () => {
    const start: Balances = { [ANN]: { 'crop:carrot': 999 } };
    expect(must(sellToStation(start, ANN, 'crop:carrot', 1)).ledger[0]?.delta).toBe(-1);
    expect(must(sellToStation(start, ANN, 'crop:carrot', 999)).inventory[ANN]).toEqual({ coin: 999 * 3 });
    for (const qty of [0, 1000, 1.5, -1]) {
      expect(() => sellToStation(start, ANN, 'crop:carrot', qty)).toThrow(CodedError);
      try {
        sellToStation(start, ANN, 'crop:carrot', qty);
      } catch (error) {
        expect((error as CodedError).message).toContain('数量要是 1 到 999 的整数');
      }
    }
    expect(start[ANN]).toEqual({ 'crop:carrot': 999 });
  });

  it('金币单笔上限是 100000，别的物品仍是 999；卖 999 个南瓜不被 999 卡住', () => {
    expect(() => checkMove(ANN, 'coin', 100_000, 'sell')).not.toThrow();
    expect(() => checkMove(ANN, 'coin', 100_001, 'sell')).toThrow(CodedError);
    expect(() => checkMove(ANN, 'crop:tulip', 999, 'sell')).not.toThrow();
    expect(() => checkMove(ANN, 'crop:tulip', 1000, 'sell')).toThrow(CodedError);
    const start: Balances = { [ANN]: { 'crop:pumpkin': 999 } };
    const sold = must(sellToStation(start, ANN, 'crop:pumpkin', 999));
    expect(sold.ledger).toEqual([
      { uid: ANN, item: 'crop:pumpkin', delta: -999, reason: 'sell' },
      { uid: ANN, item: 'coin', delta: 999 * 12, reason: 'sell' },
    ]);
    expect(sold.inventory[ANN]).toEqual({ coin: 11988 });
  });
});

describe('新手包', () => {
  it('含 50 金币', () => {
    expect(STARTER_KIT.coin).toBe(50);
    const uid = '11111111-1111-4111-8111-111111111111';
    const pack = grant({}, uid, STARTER_KIT, 'starter');
    expect(pack.inventory[uid]?.coin).toBe(50);
    expect(pack.ledger.some((row) => row.item === 'coin' && row.delta === 50 && row.reason === 'starter')).toBe(true);
  });
});

describe('账本原因', () => {
  it('内置小镇照原样', () => {
    expect(ledgerReason('buy', 'little-town', 'plot-24')).toBe('buy:little-town:plot-24');
  });
  it('长代号、大写或怪字符的地块 id 也能通过账本校验', () => {
    const slug = 'a'.repeat(31);
    for (const [pre, id] of [['buy-refund', 'Plot 7/东'], ['plant-refund', 'x'.repeat(64)], ['harvest', 'Garden-A']] as const) {
      const r = ledgerReason(pre, slug, id);
      expect(r.length).toBeLessThanOrEqual(41);
      expect(() => checkMove(ANN, 'coin', 1, r)).not.toThrow();
    }
  });
});

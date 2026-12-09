import { describe, expect, it } from 'vitest';
import { STARTER_KIT } from '../../shared/items';
import {
  CodedError, freezeOffer, grant, releaseOffer, settleOffer, takeFrom,
  type Balances, type LedgerEntry, type OfferTerms,
} from '../src/market';

const ANN = 'ann';
const BOB = 'bob';
const TULIP = 'seed:tulip';
const CARROT = 'crop:carrot';

function must<T extends { ok: true; inventory: Balances; ledger: LedgerEntry[] }>(result: T | { ok: false }): T {
  if (!result.ok) throw new Error('这步应该成功');
  return result;
}

/** 内存里的条件更新：某一步会扣成负数就整批作废，用来对照 take 的原子性。 */
function commit(bal: Balances, ledger: LedgerEntry[]): Balances | null {
  const next: Balances = {};
  for (const [uid, items] of Object.entries(bal)) next[uid] = { ...items };
  for (const entry of ledger) {
    const have = next[entry.uid]?.[entry.item] ?? 0;
    if (have + entry.delta < 0) return null;
    const qty = have + entry.delta;
    const bag = { ...(next[entry.uid] ?? {}) };
    if (qty <= 0) delete bag[entry.item];
    else bag[entry.item] = qty;
    if (Object.keys(bag).length === 0) delete next[entry.uid];
    else next[entry.uid] = bag;
  }
  return next;
}

describe('take 原子性', () => {
  it('数量不够时不扣、不记账，也不改入参', () => {
    const start: Balances = { [ANN]: { [TULIP]: 5 } };
    const first = must(takeFrom(start, ANN, TULIP, 3, 'plant'));
    expect(start).toEqual({ [ANN]: { [TULIP]: 5 } });
    expect(first.inventory).toEqual({ [ANN]: { [TULIP]: 2 } });
    expect(first.ledger).toEqual([{ uid: ANN, item: TULIP, delta: -3, reason: 'plant' }]);

    const second = takeFrom(first.inventory, ANN, TULIP, 3, 'plant');
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.code).toBe('conflict');
    expect(first.inventory).toEqual({ [ANN]: { [TULIP]: 2 } });

    const drained = must(takeFrom(first.inventory, ANN, TULIP, 2, 'plant'));
    expect(drained.inventory[ANN]).toBeUndefined();
  });

  it('同一快照上的两次扣减，第二次提交会被拒绝', () => {
    const start: Balances = { [ANN]: { fertilizer: 1 } };
    const left = must(takeFrom(start, ANN, 'fertilizer', 1, 'plant'));
    const right = must(takeFrom(start, ANN, 'fertilizer', 1, 'plant'));
    const afterLeft = commit(start, left.ledger);
    expect(afterLeft).toEqual({});
    expect(afterLeft && commit(afterLeft, right.ledger)).toBeNull();
  });

  it('非法数量和非法物品直接拒绝', () => {
    const start: Balances = { [ANN]: { [TULIP]: 3 } };
    for (const qty of [0, 1000, 1.5, -1]) {
      expect(() => takeFrom(start, ANN, TULIP, qty, 'plant')).toThrow(CodedError);
    }
    expect(() => takeFrom(start, ANN, 'gold', 1, 'plant')).toThrow(CodedError);
    expect(start).toEqual({ [ANN]: { [TULIP]: 3 } });
  });
});

describe('集市', () => {
  const offer = (status: OfferTerms['status']): OfferTerms => ({
    uid: ANN, give: TULIP, giveQty: 2, want: CARROT, wantQty: 1, status,
  });

  it('冻结、成交、双方背包和账本一致', () => {
    const start: Balances = {
      [ANN]: { [TULIP]: 5 },
      [BOB]: { [CARROT]: 4 },
    };
    const frozen = must(freezeOffer(start, ANN, TULIP, 2));
    expect(frozen.inventory[ANN]).toEqual({ [TULIP]: 3 });
    expect(frozen.ledger).toEqual([{ uid: ANN, item: TULIP, delta: -2, reason: 'offer-hold' }]);
    expect(start[ANN]).toEqual({ [TULIP]: 5 });

    const done = must(settleOffer(frozen.inventory, offer('open'), BOB));
    expect(done.inventory[ANN]).toEqual({ [TULIP]: 3, [CARROT]: 1 });
    expect(done.inventory[BOB]).toEqual({ [TULIP]: 2, [CARROT]: 3 });
    expect(done.ledger.map((row) => row.reason)).toEqual(['offer-pay', 'offer-earn', 'offer-gain']);
    expect(commit(frozen.inventory, done.ledger)).toEqual(done.inventory);
  });

  it('撤单把冻结的物品退回', () => {
    const start: Balances = { [ANN]: { [TULIP]: 5 } };
    const frozen = must(freezeOffer(start, ANN, TULIP, 2));
    const back = must(releaseOffer(frozen.inventory, offer('open'), ANN));
    expect(back.inventory).toEqual(start);
    expect(back.ledger).toEqual([{ uid: ANN, item: TULIP, delta: 2, reason: 'offer-release' }]);
    const late = settleOffer(back.inventory, offer('cancelled'), BOB);
    expect(late.ok).toBe(false);
  });

  it('余额不够时挂单和成交都不改余额', () => {
    const start: Balances = { [ANN]: { [TULIP]: 1 }, [BOB]: { [CARROT]: 0 } };
    const held = freezeOffer(start, ANN, TULIP, 2);
    expect(held.ok).toBe(false);
    expect(start).toEqual({ [ANN]: { [TULIP]: 1 }, [BOB]: { [CARROT]: 0 } });

    const frozen = must(freezeOffer({ [ANN]: { [TULIP]: 5 }, [BOB]: {} }, ANN, TULIP, 2));
    const broke = settleOffer(frozen.inventory, offer('open'), BOB);
    expect(broke.ok).toBe(false);
    if (!broke.ok) expect(broke.message).toBe('数量不够');
    expect(frozen.inventory[ANN]).toEqual({ [TULIP]: 3 });
    expect(frozen.inventory[BOB] ?? {}).toEqual({});
  });

  it('不能买自己的单，也不能撤别人的单', () => {
    const frozen = must(freezeOffer({ [ANN]: { [TULIP]: 5 } }, ANN, TULIP, 2));
    const self = settleOffer(frozen.inventory, offer('open'), ANN);
    expect(self.ok).toBe(false);
    if (!self.ok) expect(self.code).toBe('forbidden');
    expect(frozen.inventory).toEqual({ [ANN]: { [TULIP]: 3 } });

    const stolen = releaseOffer(frozen.inventory, offer('open'), BOB);
    expect(stolen.ok).toBe(false);
    if (!stolen.ok) expect(stolen.code).toBe('forbidden');
  });
});

describe('新手包', () => {
  it('按物品各记一笔正账', () => {
    const uid = '11111111-1111-4111-8111-111111111111';
    const pack = grant({}, uid, STARTER_KIT, 'starter');
    expect(pack.inventory[uid]).toEqual(STARTER_KIT);
    expect(pack.ledger.map((row) => row.delta)).toEqual(Object.values(STARTER_KIT));
    expect(pack.ledger.every((row) => row.reason === 'starter')).toBe(true);
  });
});

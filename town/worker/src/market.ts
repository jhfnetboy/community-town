// 背包和集市的纯逻辑。不碰 SQLite：Directory 在 transactionSync 里读出余额、调用这里、再按账本落库。
// 这些函数都不修改入参。数量不够时返回 ok:false，不产生账本；入参不合法则抛带 code 的 CodedError。
import { CROPS, MATERIALS, SEED_PRICE, isItem, seedOf, sellPriceOf } from '../../shared/items';

/** 跨 RPC 时自定义字段会丢，所以把 code 写进 name，并放进 message 的 [code] 前缀。 */
export class CodedError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(`[${code}] ${message}`);
    this.code = code;
    this.name = code;
  }
}

/** uid → 物品 → 数量。缺的键就是 0。 */
export type Balances = { [uid: string]: { [item: string]: number } };
export interface LedgerEntry { uid: string; item: string; delta: number; reason: string }
export type Result =
  | { ok: true; inventory: Balances; ledger: LedgerEntry[] }
  | { ok: false; code: string; message: string };

export interface OfferTerms {
  uid: string;
  give: string;
  giveQty: number;
  want: string;
  wantQty: number;
  status: string;
}

export const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,30}$/;
const ACTOR_RE = /^[A-Za-z0-9_-]{1,64}$/;
const REASON_RE = /^[a-z][a-z0-9_:-]{0,40}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SKINS = new Set(['default', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);

export function checkSlug(value: unknown): string {
  if (typeof value !== 'string' || !SLUG_RE.test(value)) throw new CodedError('bad_request', '小镇代号不合法');
  return value;
}

export function checkUuid(value: unknown, what = 'id'): string {
  if (typeof value !== 'string' || !UUID_RE.test(value)) throw new CodedError('bad_request', `${what}不合法`);
  return value;
}

export function checkLabel(value: unknown, min: number, max: number, what: string): string {
  if (typeof value !== 'string') throw new CodedError('bad_request', `${what}不合法`);
  const text = value.trim();
  if (/[\u0000-\u001F\u007F]/.test(text)) throw new CodedError('bad_request', `${what}含有控制字符`);
  const n = [...text].length;
  if (n < min || n > max) throw new CodedError('bad_request', `${what}需要 ${min} 到 ${max} 个字符`);
  return text;
}

export function checkNote(value: unknown): string {
  if (value == null || value === '') return '';
  return checkLabel(value, 0, 400, '说明');
}

/** 名字去掉控制字符再量长度。空的、超过 16 个字都拒绝。 */
export function cleanPersonName(value: unknown): string {
  if (typeof value !== 'string') throw new CodedError('bad_request', '名字不合法');
  const text = value.replace(/[\u0000-\u001F\u007F]/g, '').trim();
  const n = [...text].length;
  if (n < 1 || n > 16) throw new CodedError('bad_request', '名字需要 1 到 16 个字符');
  return text;
}

export function checkSkin(value: unknown): string {
  const skin = value == null ? 'default' : value;
  if (typeof skin !== 'string' || !SKINS.has(skin)) throw new CodedError('bad_request', '皮肤不在白名单里');
  return skin;
}

export function checkIp(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9.:]{1,64}$/.test(value)) throw new CodedError('bad_request', '地址不合法');
  return value;
}

/** 入库用种子 id。裸作物 id（tulip）和 seed:tulip 都认。 */
export function canonSpecialty(value: unknown): string {
  if (typeof value !== 'string') throw new CodedError('bad_request', '特产不合法');
  const text = value.trim();
  if (seedOf(text)) return text;
  if (CROPS[text]) return `seed:${text}`;
  throw new CodedError('bad_request', '特产要是作物或它的种子，例如 tulip 或 seed:tulip');
}

/**
 * 新建游客不限流的来源：本地 wrangler dev 把 CF-Connecting-IP 设成 127.0.0.1（没有这个头时记成 unknown）。
 * 线上 Cloudflare 填的是访客的公网 IP，不会是回环地址，所以这里放行不影响线上。
 */
export function guestRateExempt(ip: string): boolean {
  return ip === 'unknown' || ip === '127.0.0.1' || ip === '::1';
}

/** 固定窗口限流的一步：窗口过期或没有记录就从 1 重新计；已满返回 ok:false，计数不变。 */
export function rateStep(row: { windowStart: number; n: number } | null, now: number, limit: number, windowMs: number): { ok: boolean; windowStart: number; n: number } {
  if (!row || now - row.windowStart >= windowMs) return { ok: true, windowStart: now, n: 1 };
  if (row.n >= limit) return { ok: false, windowStart: row.windowStart, n: row.n };
  return { ok: true, windowStart: row.windowStart, n: row.n + 1 };
}

/**
 * 账本原因 <前缀>:<镇>:<地>，整理成 REASON_RE 能接受的样子：转小写、别的字符换成 -、截到 41 个字符。
 * 社区小镇的代号可到 31 个字符、地块 id 来自地图对象名（不校验），原样拼接会超长或含大写，导致扣款或退款被拒。
 */
export function ledgerReason(prefix: string, slug: string, plot: string): string {
  return `${prefix}:${slug}:${plot}`.toLowerCase().replace(/[^a-z0-9_:-]/g, '-').slice(0, 41);
}

export function checkMove(uid: string, item: string, qty: number, reason: string): void {
  if (typeof uid !== 'string' || !ACTOR_RE.test(uid)) throw new CodedError('bad_request', '用户 id 不合法');
  if (typeof item !== 'string' || !isItem(item)) throw new CodedError('bad_request', '不是已知物品');
  // 金币一次可以到 10 万（卖 999 个南瓜、集市用金币标价）；别的物品仍是 1..999。
  const cap = item === 'coin' ? 100_000 : 999;
  if (typeof qty !== 'number' || !Number.isInteger(qty) || qty < 1 || qty > cap) {
    throw new CodedError('bad_request', `数量要是 1 到 ${cap} 的整数`);
  }
  if (typeof reason !== 'string' || !REASON_RE.test(reason)) throw new CodedError('bad_request', '账本原因不合法');
}

function have(bal: Balances, uid: string, item: string): number {
  return bal[uid]?.[item] ?? 0;
}

function withQty(bal: Balances, uid: string, item: string, qty: number): Balances {
  const out: Balances = {};
  for (const [id, items] of Object.entries(bal)) out[id] = { ...items };
  const bag = { ...(out[uid] ?? {}) };
  if (qty <= 0) delete bag[item];
  else bag[item] = qty;
  if (Object.keys(bag).length === 0) delete out[uid];
  else out[uid] = bag;
  return out;
}

/** 扣物品。不够则 ok:false，余额和账本都不变。 */
export function takeFrom(bal: Balances, uid: string, item: string, qty: number, reason: string): Result {
  checkMove(uid, item, qty, reason);
  if (have(bal, uid, item) < qty) return { ok: false, code: 'conflict', message: '数量不够' };
  return {
    ok: true,
    inventory: withQty(bal, uid, item, have(bal, uid, item) - qty),
    ledger: [{ uid, item, delta: -qty, reason }],
  };
}

/** 加物品，并记一条正的账。 */
export function giveTo(bal: Balances, uid: string, item: string, qty: number, reason: string): { inventory: Balances; ledger: LedgerEntry[] } {
  checkMove(uid, item, qty, reason);
  return {
    inventory: withQty(bal, uid, item, have(bal, uid, item) + qty),
    ledger: [{ uid, item, delta: qty, reason }],
  };
}

/**
 * 一次扣多种物品。先确认每一种都够，再扣；有一种不够就 ok:false，入参不动，也不产生半截账本。
 * 空对象直接成功（什么都不扣）。
 */
export function takeItems(bal: Balances, uid: string, items: { [item: string]: number }, reason: string): Result {
  const entries = Object.entries(items);
  if (entries.length === 0) return { ok: true, inventory: bal, ledger: [] };
  for (const [item, qty] of entries) checkMove(uid, item, qty, reason);
  for (const [item, qty] of entries) {
    if (have(bal, uid, item) < qty) return { ok: false, code: 'conflict', message: '数量不够' };
  }
  let inventory = bal;
  const ledger: LedgerEntry[] = [];
  for (const [item, qty] of entries) {
    const next = takeFrom(inventory, uid, item, qty, reason);
    if (!next.ok) return next;
    inventory = next.inventory;
    ledger.push(...next.ledger);
  }
  return { ok: true, inventory, ledger };
}

/** 一次加多种物品。空对象不记账，入参原样返回。 */
export function giveItems(bal: Balances, uid: string, items: { [item: string]: number }, reason: string): { inventory: Balances; ledger: LedgerEntry[] } {
  const entries = Object.entries(items);
  if (entries.length === 0) return { inventory: bal, ledger: [] };
  let inventory = bal;
  const ledger: LedgerEntry[] = [];
  for (const [item, qty] of entries) {
    const next = giveTo(inventory, uid, item, qty, reason);
    inventory = next.inventory;
    ledger.push(...next.ledger);
  }
  return { inventory, ledger };
}

/** 把一组发放（新手包）收成一次余额和多条账。 */
export function grant(bal: Balances, uid: string, items: { [item: string]: number }, reason: string): { inventory: Balances; ledger: LedgerEntry[] } {
  let inventory = bal;
  const ledger: LedgerEntry[] = [];
  for (const [item, qty] of Object.entries(items)) {
    const next = giveTo(inventory, uid, item, qty, reason);
    inventory = next.inventory;
    ledger.push(...next.ledger);
  }
  return { inventory, ledger };
}

/** 挂单冻结：从背包扣掉 give，账本原因 offer-hold。 */
export function freezeOffer(bal: Balances, uid: string, give: string, giveQty: number): Result {
  return takeFrom(bal, uid, give, giveQty, 'offer-hold');
}

function checkTerms(offer: OfferTerms): void {
  checkMove(offer.uid, offer.give, offer.giveQty, 'offer-hold');
  checkMove(offer.uid, offer.want, offer.wantQty, 'offer-pay');
  if (offer.status !== 'open' && offer.status !== 'taken' && offer.status !== 'cancelled') {
    throw new CodedError('bad_request', '挂单状态不合法');
  }
}

/**
 * 成交。买家付 want，卖家得 want，买家得 give（give 已在挂单时冻结，不再从卖家背包扣）。
 * 不能买自己的单。任何一步不够，整笔作废。
 */
export function settleOffer(bal: Balances, offer: OfferTerms, buyer: string): Result {
  checkTerms(offer);
  checkMove(buyer, offer.want, offer.wantQty, 'offer-pay');
  if (offer.status !== 'open') return { ok: false, code: 'conflict', message: '挂单已经结束' };
  if (offer.uid === buyer) return { ok: false, code: 'forbidden', message: '不能买自己的挂单' };
  if (have(bal, buyer, offer.want) < offer.wantQty) return { ok: false, code: 'conflict', message: '数量不够' };

  const pay = takeFrom(bal, buyer, offer.want, offer.wantQty, 'offer-pay');
  if (!pay.ok) return pay;
  const earn = giveTo(pay.inventory, offer.uid, offer.want, offer.wantQty, 'offer-earn');
  const gain = giveTo(earn.inventory, buyer, offer.give, offer.giveQty, 'offer-gain');
  return { ok: true, inventory: gain.inventory, ledger: [...pay.ledger, ...earn.ledger, ...gain.ledger] };
}

/**
 * 收购站：扣收获物、按卖价加金币。两条账的原因都是 sell。
 * 不是收获物或数量不在 1..999 抛 bad_request；数量不够则 ok:false，入参不动。
 */
export function sellToStation(bal: Balances, uid: string, item: string, qty: number): Result {
  if (typeof uid !== 'string' || !ACTOR_RE.test(uid)) throw new CodedError('bad_request', '用户 id 不合法');
  if (typeof qty !== 'number' || !Number.isInteger(qty) || qty < 1 || qty > 999) {
    throw new CodedError('bad_request', '数量要是 1 到 999 的整数');
  }
  const price = typeof item === 'string' ? sellPriceOf(item) : null;
  if (price == null) throw new CodedError('bad_request', '收购站只收收获物');
  const coins = price * qty;
  checkMove(uid, 'coin', coins, 'sell');
  const taken = takeFrom(bal, uid, item, qty, 'sell');
  if (!taken.ok) return taken;
  const paid = giveTo(taken.inventory, uid, 'coin', coins, 'sell');
  return { ok: true, inventory: paid.inventory, ledger: [...taken.ledger, ...paid.ledger] };
}

/**
 * 收购站买建材或已知种子：扣 unitPrice×qty 金币，加 qty 个该物品。
 * 两条账的原因都是 mat（Directory 落库前换成带小镇的原因：建材 mat:、种子 seed:）。
 * 收购站不卖的物品、单价不是正整数、或数量不在 1..99，抛 bad_request。金币不够则 ok:false，入参不动。
 */
export function buyFromStation(bal: Balances, uid: string, item: string, qty: number, unitPrice: number): Result {
  if (typeof uid !== 'string' || !ACTOR_RE.test(uid)) throw new CodedError('bad_request', '用户 id 不合法');
  if (typeof qty !== 'number' || !Number.isInteger(qty) || qty < 1 || qty > 99) {
    throw new CodedError('bad_request', '数量要是 1 到 99 的整数');
  }
  const soldHere = typeof item === 'string' && (Object.hasOwn(MATERIALS, item)
    || (item.startsWith('seed:') && Object.hasOwn(SEED_PRICE, item.slice(5))));
  if (!soldHere) throw new CodedError('bad_request', '收购站不卖这个');
  if (typeof unitPrice !== 'number' || !Number.isInteger(unitPrice) || unitPrice < 1) {
    throw new CodedError('bad_request', '单价不合法');
  }
  const coins = unitPrice * qty;
  if (have(bal, uid, 'coin') < coins) return { ok: false, code: 'conflict', message: '金币不够' };
  const paid = takeFrom(bal, uid, 'coin', coins, 'mat');
  if (!paid.ok) return { ok: false, code: 'conflict', message: '金币不够' };
  const got = giveTo(paid.inventory, uid, item, qty, 'mat');
  return { ok: true, inventory: got.inventory, ledger: [...paid.ledger, ...got.ledger] };
}

/** 撤单：把冻结的 give 退回挂单人，账本原因 offer-release。 */
export function releaseOffer(bal: Balances, offer: OfferTerms, uid: string): Result {
  checkTerms(offer);
  checkMove(uid, offer.give, offer.giveQty, 'offer-release');
  if (offer.uid !== uid) return { ok: false, code: 'forbidden', message: '只能撤回自己的挂单' };
  if (offer.status !== 'open') return { ok: false, code: 'conflict', message: '挂单已经结束' };
  const back = giveTo(bal, uid, offer.give, offer.giveQty, 'offer-release');
  return { ok: true, inventory: back.inventory, ledger: back.ledger };
}

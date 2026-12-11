// 全局 Directory Durable Object：社区、小镇、门、背包、集市、账本。
// 余额变动的规则在 market.ts；这里只在一次 transactionSync 里读、算、写，中间不 await。
import { DurableObject } from 'cloudflare:workers';
import { sha256Hex } from './auth';
import type { Env } from './env';
import type { DirectoryRpc, TownMeta } from '../../shared/directory-api';
import { SEED_PRICE, STARTER_KIT, stationPrice } from '../../shared/items';
import {
  CodedError, buyFromStation, canonSpecialty, checkIp, checkLabel, checkMove, checkNote, checkSkin, checkSlug, checkUuid,
  cleanPersonName, freezeOffer, giveItems as creditItems, grant, guestRateExempt, ledgerReason, rateStep, releaseOffer, sellToStation, settleOffer, takeFrom, giveTo, takeItems as debitItems,
  type Balances, type LedgerEntry, type OfferTerms,
} from './market';

export interface DoorView { id: string; fromSlug: string; toSlug: string; entry: string; status: string }
export interface TownView {
  slug: string; name: string; specialty: string | null; mapUrl: string;
  online: number; communityId: string | null; doors: DoorView[];
}
export interface UserView { id: string; name: string; skin: string; created: number }
export interface UserBundle { user: UserView; inventory: { [item: string]: number } }
/** Passport 登录的结果：existing 已绑过；linked 首次登录，绑了浏览器里的游客；created 首次登录，新建了用户。 */
export interface LinkResult extends UserBundle { how: 'existing' | 'linked' | 'created' }
export interface OfferView {
  id: string; uid: string; give: string; giveQty: number; want: string; wantQty: number;
  town: string; status: string; created: number;
}
export interface ApplicationView {
  id: string; name: string; contact: string; note: string; status: string; created: number; communityId: string | null;
}
export interface CommunityView { id: string; name: string; admins: { uid: string; name: string }[]; towns: string[] }
/** 后台用的身份：是否已绑 Passport、管理哪些社区。平台管理员由 Worker 按 ADMIN_UIDS 判断，不在这里。 */
export interface ManagerView { linked: boolean; communities: { id: string; name: string }[] }
export interface DirectoryApi extends DirectoryRpc {
  managerOf(uid: string): Promise<ManagerView>;
  listApplications(): Promise<ApplicationView[]>;
  rejectApplication(id: string): Promise<{ id: string; status: 'rejected' }>;
  listCommunities(): Promise<CommunityView[]>;
  addCommunityAdmin(communityId: string, uid: string): Promise<{ communityId: string; uid: string; name: string }>;
  removeCommunityAdmin(communityId: string, uid: string): Promise<{ removed: boolean }>;
  upsertUser(uid: string, name: string, skin: string, ip: string): Promise<UserBundle>;
  linkIdentity(issuer: string, sub: string, guestUid: string | null, ip: string): Promise<LinkResult>;
  isLinked(uid: string): Promise<boolean>;
  me(uid: string): Promise<UserBundle | null>;
  listTowns(): Promise<TownView[]>;
  townDetail(slug: string): Promise<TownView | null>;
  apply(body: { name: string; contact: string; note: string }, ip: string): Promise<{ id: string; status: string }>;
  approve(id: string): Promise<{ communityId: string; name: string; apiKey: string }>;
  communityByKey(key: string): Promise<{ id: string; name: string } | null>;
  createTown(communityId: string, town: { slug: string; name: string; specialty: string }): Promise<TownView>;
  requestDoor(fromSlug: string, toSlug: string, entry: string, communityId: string): Promise<DoorView>;
  acceptDoor(id: string, communityId: string): Promise<DoorView>;
  listDoors(): Promise<DoorView[]>;
  /** 后台用：scope 是能管的社区 id 列表，'all' = 平台管理员。归属在事务里校验。 */
  updateTown(slug: string, patch: { name?: unknown; specialty?: unknown }, scope: string[] | 'all'): Promise<TownView>;
  acceptDoorManaged(id: string, scope: string[] | 'all'): Promise<DoorView>;
  rotateCommunityKey(communityId: string): Promise<{ communityId: string; apiKey: string }>;
  market(): Promise<{ offers: OfferView[] }>;
  createOffer(uid: string, give: string, giveQty: number, want: string, wantQty: number, town: string): Promise<{ offer: OfferView; inventory: { [item: string]: number } }>;
  takeOffer(uid: string, offerId: string): Promise<{ offer: OfferView; inventory: { [item: string]: number } }>;
  cancelOffer(uid: string, offerId: string): Promise<{ offer: OfferView; inventory: { [item: string]: number } }>;
  sell(uid: string, item: string, qty: number): Promise<{ item: string; qty: number; coins: number; inventory: { [item: string]: number } }>;
}

interface BuiltinTown { slug: string; name: string; specialty: string | null; mapUrl: string }
interface TownRow { slug: string; community_id: string; name: string; specialty: string | null }
interface DoorRow { id: string; from_slug: string; to_slug: string; entry: string; status: string }
interface OfferRow {
  id: string; uid: string; give_item: string; give_qty: number; want_item: string; want_qty: number;
  town: string; status: string; created: number;
}

const HOUR_MS = 60 * 60 * 1000;
const APPLY_LIMIT = 10;
/** 同一个 IP 每小时最多新建这么多游客（新手包里有种子和金币，防止开小号刷）。登录已有账号不算。 */
const GUEST_LIMIT = 30;

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function hex(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += b.toString(16).padStart(2, '0');
  return s;
}

function checkEntry(value: unknown): string {
  const entry = checkLabel(value, 1, 40, '入口名字');
  if (entry.includes('/') || entry.includes('\\') || entry.includes('..')) throw new CodedError('bad_request', '入口名字不合法');
  return entry;
}

function doorView(row: DoorRow): DoorView {
  return { id: String(row.id), fromSlug: String(row.from_slug), toSlug: String(row.to_slug), entry: String(row.entry), status: String(row.status) };
}

function offerView(row: OfferRow): OfferView {
  return {
    id: String(row.id), uid: String(row.uid), give: String(row.give_item), giveQty: Number(row.give_qty),
    want: String(row.want_item), wantQty: Number(row.want_qty), town: String(row.town ?? ''),
    status: String(row.status), created: Number(row.created),
  };
}

function termsOf(row: OfferRow): OfferTerms {
  return { uid: String(row.uid), give: String(row.give_item), giveQty: Number(row.give_qty), want: String(row.want_item), wantQty: Number(row.want_qty), status: String(row.status) };
}

export class Directory extends DurableObject<Env> implements DirectoryRpc {
  #builtinCache: BuiltinTown[] | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    void ctx.blockConcurrencyWhile(async () => { this.#ensureSchema(); });
  }

  #ensureSchema(): void {
    const sql = this.ctx.storage.sql;
    const tables = [
      `CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, skin TEXT NOT NULL, created INTEGER NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS applications (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, contact TEXT NOT NULL, note TEXT NOT NULL,
        status TEXT NOT NULL, created INTEGER NOT NULL, community_id TEXT)`,
      `CREATE TABLE IF NOT EXISTS communities (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, api_key_hash TEXT NOT NULL UNIQUE)`,
      `CREATE TABLE IF NOT EXISTS towns (
        slug TEXT PRIMARY KEY, community_id TEXT NOT NULL, name TEXT NOT NULL, specialty TEXT, created INTEGER NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS doors (
        id TEXT PRIMARY KEY, from_slug TEXT NOT NULL, to_slug TEXT NOT NULL, entry TEXT NOT NULL, status TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS inventory (
        uid TEXT NOT NULL, item TEXT NOT NULL, qty INTEGER NOT NULL, PRIMARY KEY (uid, item))`,
      `CREATE TABLE IF NOT EXISTS offers (
        id TEXT PRIMARY KEY, uid TEXT NOT NULL, give_item TEXT NOT NULL, give_qty INTEGER NOT NULL,
        want_item TEXT NOT NULL, want_qty INTEGER NOT NULL, town TEXT NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS ledger (
        id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, uid TEXT NOT NULL, item TEXT NOT NULL, delta INTEGER NOT NULL, reason TEXT NOT NULL)`,
      // 在线人数和申请限流不在设计的八张表里，但 RPC / HTTP 要记，单独放。
      `CREATE TABLE IF NOT EXISTS online (slug TEXT PRIMARY KEY, n INTEGER NOT NULL)`,
      // Passport（OIDC）身份 → 我们的用户。一个身份只对应一个用户，一个用户也只绑一个身份。
      `CREATE TABLE IF NOT EXISTS identities (
        issuer TEXT NOT NULL, sub TEXT NOT NULL, uid TEXT NOT NULL UNIQUE, created INTEGER NOT NULL,
        PRIMARY KEY (issuer, sub))`,
      // 社区管理员：平台管理员在后台按用户 ID 指派。一个人可以管几个社区，一个社区可以有几个管理员。
      `CREATE TABLE IF NOT EXISTS community_admins (
        community_id TEXT NOT NULL, uid TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY (community_id, uid))`,
      `CREATE TABLE IF NOT EXISTS rate (ip TEXT PRIMARY KEY, window_start INTEGER NOT NULL, n INTEGER NOT NULL)`,
    ];
    for (const stmt of tables) sql.exec(stmt);
  }

  #tx<T>(fn: () => T): T {
    return this.ctx.storage.transactionSync(fn);
  }

  #rows<T>(query: string, ...binds: SqlStorageValue[]): T[] {
    return this.ctx.storage.sql.exec<Record<string, SqlStorageValue>>(query, ...binds).toArray() as T[];
  }

  #exec(query: string, ...binds: SqlStorageValue[]): number {
    const cur = this.ctx.storage.sql.exec(query, ...binds);
    const written = cur.rowsWritten;
    cur.toArray();
    return written;
  }

  async #loadBuiltins(): Promise<BuiltinTown[]> {
    if (this.#builtinCache) return this.#builtinCache;
    let res: Response;
    try {
      res = await this.env.ASSETS.fetch(new Request('https://assets.local/maps/builtin.json'));
    } catch {
      return [];
    }
    if (!res.ok) return [];
    let data: unknown;
    try { data = await res.json(); } catch { return []; }
    if (!Array.isArray(data)) return [];
    const list: BuiltinTown[] = [];
    for (const row of data) {
      if (!row || typeof row !== 'object') continue;
      const rec = row as Record<string, unknown>;
      if (typeof rec.slug !== 'string' || !/^[a-z0-9][a-z0-9-]{1,30}$/.test(rec.slug)) continue;
      if (typeof rec.name !== 'string' || [...rec.name.trim()].length < 1 || [...rec.name.trim()].length > 80) continue;
      const mapUrl = typeof rec.mapUrl === 'string' && rec.mapUrl.startsWith('/maps/') && !rec.mapUrl.includes('..') && !rec.mapUrl.includes('\\')
        ? rec.mapUrl
        : `/maps/${rec.slug}/town.tmj`;
      const specialty = typeof rec.specialty === 'string' && rec.specialty.trim() && [...rec.specialty.trim()].length <= 40
        ? rec.specialty.trim()
        : null;
      list.push({ slug: rec.slug, name: rec.name.trim(), specialty, mapUrl });
    }
    this.#builtinCache = list;
    return list;
  }

  #balances(uids: string[]): Balances {
    const out: Balances = {};
    for (const uid of uids) {
      const bag: { [item: string]: number } = {};
      for (const row of this.#rows<{ item: string; qty: number }>(`SELECT item, qty FROM inventory WHERE uid = ? ORDER BY item`, uid)) {
        bag[String(row.item)] = Number(row.qty);
      }
      if (Object.keys(bag).length > 0) out[uid] = bag;
    }
    return out;
  }

  /** 某人当前的背包（TownRoom 盖 / 拆之后推给本人用）。 */
  async inventory(uid: string): Promise<{ [item: string]: number }> {
    return this.#bag(checkUuid(uid, '用户'));
  }

  #bag(uid: string): { [item: string]: number } {
    return { ...(this.#balances([uid])[uid] ?? {}) };
  }

  /** 按账本增减。扣的时候数量不够就抛错，整笔事务回滚。 */
  #applyLedger(entries: LedgerEntry[], ts = Date.now()): void {
    for (const entry of entries) {
      if (!Number.isInteger(entry.delta) || entry.delta === 0) continue;
      if (entry.delta > 0) {
        this.#exec(
          `INSERT INTO inventory (uid, item, qty) VALUES (?, ?, ?)
           ON CONFLICT(uid, item) DO UPDATE SET qty = qty + excluded.qty`,
          entry.uid, entry.item, entry.delta,
        );
      } else {
        const wrote = this.#exec(
          `UPDATE inventory SET qty = qty + ? WHERE uid = ? AND item = ? AND qty >= ?`,
          entry.delta, entry.uid, entry.item, -entry.delta,
        );
        if (wrote !== 1) throw new CodedError('conflict', '数量不够');
        this.#exec(`DELETE FROM inventory WHERE uid = ? AND item = ? AND qty <= 0`, entry.uid, entry.item);
      }
      this.#exec(
        `INSERT INTO ledger (ts, uid, item, delta, reason) VALUES (?, ?, ?, ?, ?)`,
        ts, entry.uid, entry.item, entry.delta, entry.reason,
      );
    }
  }

  #mustOk(result: { ok: true; inventory: Balances; ledger: LedgerEntry[] } | { ok: false; code: string; message: string }): asserts result is { ok: true; inventory: Balances; ledger: LedgerEntry[] } {
    if (!result.ok) throw new CodedError(result.code, result.message);
  }

  #metaOf(slug: string, builtins: BuiltinTown[]): TownMeta | null {
    const row = this.#rows<{ name: string; specialty: string | null }>(`SELECT name, specialty FROM towns WHERE slug = ?`, slug)[0];
    if (row) return { slug, name: String(row.name), specialty: textOrNull(row.specialty), mapUrl: `/maps/${slug}/town.tmj` };
    const builtin = builtins.find((item) => item.slug === slug);
    return builtin ? { slug: builtin.slug, name: builtin.name, specialty: builtin.specialty, mapUrl: builtin.mapUrl } : null;
  }

  #compose(builtins: BuiltinTown[]): TownView[] {
    const db = this.#rows<TownRow>(`SELECT slug, community_id, name, specialty FROM towns`);
    const online = new Map(this.#rows<{ slug: string; n: number }>(`SELECT slug, n FROM online`).map((row) => [String(row.slug), Number(row.n)]));
    const doors = this.#rows<DoorRow>(`SELECT id, from_slug, to_slug, entry, status FROM doors ORDER BY rowid`).map(doorView);
    const by = new Map<string, TownView>();
    for (const item of builtins) {
      by.set(item.slug, { slug: item.slug, name: item.name, specialty: item.specialty, mapUrl: item.mapUrl, online: online.get(item.slug) ?? 0, communityId: null, doors: [] });
    }
    for (const row of db) {
      const slug = String(row.slug);
      by.set(slug, {
        slug, name: String(row.name), specialty: textOrNull(row.specialty), mapUrl: `/maps/${slug}/town.tmj`,
        online: online.get(slug) ?? 0, communityId: String(row.community_id), doors: [],
      });
    }
    for (const door of doors) {
      by.get(door.fromSlug)?.doors.push(door);
      if (door.toSlug !== door.fromSlug) by.get(door.toSlug)?.doors.push(door);
    }
    return [...by.values()].sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  }

  #userBundle(uid: string): UserBundle | null {
    const row = this.#rows<{ name: string; skin: string; created: number }>(`SELECT name, skin, created FROM users WHERE id = ?`, uid)[0];
    if (!row) return null;
    return {
      user: { id: uid, name: String(row.name), skin: String(row.skin), created: Number(row.created) },
      inventory: this.#bag(uid),
    };
  }

  #ownTown(slug: string, communityId: string, builtins: BuiltinTown[]): void {
    const row = this.#rows<{ community_id: string }>(`SELECT community_id FROM towns WHERE slug = ?`, slug)[0];
    if (!row) {
      if (builtins.some((item) => item.slug === slug)) throw new CodedError('forbidden', '内置小镇不属于任何社区');
      throw new CodedError('not_found', '没有这个小镇');
    }
    if (String(row.community_id) !== communityId) throw new CodedError('forbidden', '这个小镇不属于当前社区');
  }

  /** 按 key 限流（key 例如 IP，或 guest:IP），每小时最多 limit 次；超了抛 rate_limited，事务回滚。 */
  #consumeRate(key: string, now: number, limit: number, message: string): void {
    const row = this.#rows<{ window_start: number; n: number }>(`SELECT window_start, n FROM rate WHERE ip = ?`, key)[0];
    const step = rateStep(row ? { windowStart: Number(row.window_start), n: Number(row.n) } : null, now, limit, HOUR_MS);
    if (!step.ok) throw new CodedError('rate_limited', message);
    this.#exec(
      `INSERT INTO rate (ip, window_start, n) VALUES (?, ?, ?)
       ON CONFLICT(ip) DO UPDATE SET window_start = excluded.window_start, n = excluded.n`,
      key, step.windowStart, step.n,
    );
  }

  async town(slug: string): Promise<TownMeta | null> {
    if (typeof slug !== 'string' || !/^[a-z0-9][a-z0-9-]{1,30}$/.test(slug)) return null;
    const builtins = await this.#loadBuiltins();
    return this.#tx(() => this.#metaOf(slug, builtins));
  }

  async take(uid: string, item: string, qty: number, reason: string): Promise<boolean> {
    const id = checkUuid(uid, '用户');
    checkMove(id, item, qty, reason);
    return this.#tx(() => {
      const result = takeFrom(this.#balances([id]), id, item, qty, reason);
      if (!result.ok) return false;
      this.#applyLedger(result.ledger);
      return true;
    });
  }

  async give(uid: string, item: string, qty: number, reason: string): Promise<void> {
    const id = checkUuid(uid, '用户');
    checkMove(id, item, qty, reason);
    this.#tx(() => {
      const result = giveTo(this.#balances([id]), id, item, qty, reason);
      this.#applyLedger(result.ledger);
    });
  }

  /** 物品表必须是普通对象。数量和原因不合法就抛错，不进事务。 */
  #itemBag(uid: string, items: unknown, reason: string): { [item: string]: number } {
    if (items == null || typeof items !== 'object' || Array.isArray(items)) throw new CodedError('bad_request', '物品不合法');
    const bag: { [item: string]: number } = {};
    for (const [item, qty] of Object.entries(items as Record<string, unknown>)) {
      if (typeof qty !== 'number') throw new CodedError('bad_request', '数量要是 1 到 999 的整数');
      checkMove(uid, item, qty, reason);
      bag[item] = qty;
    }
    return bag;
  }

  async takeItems(uid: string, items: { [item: string]: number }, reason: string): Promise<boolean> {
    const id = checkUuid(uid, '用户');
    const bag = this.#itemBag(id, items, reason);
    if (Object.keys(bag).length === 0) return true;
    return this.#tx(() => {
      const result = debitItems(this.#balances([id]), id, bag, reason);
      if (!result.ok) return false;
      this.#applyLedger(result.ledger);
      return true;
    });
  }

  async giveItems(uid: string, items: { [item: string]: number }, reason: string): Promise<void> {
    const id = checkUuid(uid, '用户');
    const bag = this.#itemBag(id, items, reason);
    if (Object.keys(bag).length === 0) return;
    this.#tx(() => {
      const result = creditItems(this.#balances([id]), id, bag, reason);
      this.#applyLedger(result.ledger);
    });
  }

  async reportOnline(slug: string, online: number): Promise<void> {
    const id = checkSlug(slug);
    if (typeof online !== 'number' || !Number.isInteger(online) || online < 0 || online > 1_000_000) {
      throw new CodedError('bad_request', '在线人数不合法');
    }
    this.#tx(() => {
      this.#exec(
        `INSERT INTO online (slug, n) VALUES (?, ?) ON CONFLICT(slug) DO UPDATE SET n = excluded.n`,
        id, online,
      );
    });
  }

  async upsertUser(uid: string, name: string, skin: string, ip: string): Promise<UserBundle> {
    const id = checkUuid(uid, '用户');
    const clean = cleanPersonName(name);
    const chosen = checkSkin(skin);
    const cleanIp = checkIp(ip);
    return this.#tx(() => {
      const existing = this.#rows<{ id: string }>(`SELECT id FROM users WHERE id = ?`, id)[0];
      if (existing) {
        this.#exec(`UPDATE users SET name = ?, skin = ? WHERE id = ?`, clean, chosen, id);
      } else {
        // 本地开发（回环地址或没有 IP 头）不限，免得 e2e 跑几轮就被挡；线上每个请求都带访客的真实 IP。
        if (!guestRateExempt(cleanIp)) this.#consumeRate(`guest:${cleanIp}`, Date.now(), GUEST_LIMIT, '新建游客太频繁，请一小时后再试');
        this.#exec(`INSERT INTO users (id, name, skin, created) VALUES (?, ?, ?, ?)`, id, clean, chosen, Date.now());
        this.#applyLedger(grant({}, id, STARTER_KIT, 'starter').ledger);
      }
      const bundle = this.#userBundle(id);
      if (!bundle) throw new CodedError('internal', '用户写入失败');
      return bundle;
    });
  }

  /**
   * Passport 登录后找到或建立我们的用户（在一个事务里读算写）：
   * - (issuer, sub) 已绑过 → 就是那个用户，忽略浏览器里的游客；
   * - 没绑过、浏览器里有游客、这个游客存在且还没绑别的身份 → 绑这个游客（地、背包、管理员身份都保留）；
   * - 否则新建用户并发新手包（和新建游客一样按 IP 限流）。
   */
  async linkIdentity(issuer: string, sub: string, guestUid: string | null, ip: string): Promise<LinkResult> {
    if (typeof issuer !== 'string' || issuer.length < 8 || issuer.length > 200) throw new CodedError('bad_request', '身份发行方不合法');
    if (typeof sub !== 'string' || sub.length < 1 || sub.length > 255) throw new CodedError('bad_request', '身份不合法');
    const guest = guestUid == null ? null : checkUuid(guestUid, '用户');
    const cleanIp = checkIp(ip);
    return this.#tx(() => {
      const bundleOf = (id: string, how: LinkResult['how']): LinkResult => {
        const b = this.#userBundle(id);
        if (!b) throw new CodedError('internal', '用户写入失败');
        return { ...b, how };
      };
      const bound = this.#rows<{ uid: string }>(`SELECT uid FROM identities WHERE issuer = ? AND sub = ?`, issuer, sub)[0];
      if (bound) return bundleOf(bound.uid, 'existing');
      const now = Date.now();
      if (guest
        && this.#rows(`SELECT id FROM users WHERE id = ?`, guest)[0]
        && !this.#rows(`SELECT uid FROM identities WHERE uid = ?`, guest)[0]) {
        this.#exec(`INSERT INTO identities (issuer, sub, uid, created) VALUES (?, ?, ?, ?)`, issuer, sub, guest, now);
        return bundleOf(guest, 'linked');
      }
      if (!guestRateExempt(cleanIp)) this.#consumeRate(`guest:${cleanIp}`, now, GUEST_LIMIT, '新建用户太频繁，请一小时后再试');
      const id = crypto.randomUUID();
      this.#exec(`INSERT INTO users (id, name, skin, created) VALUES (?, ?, ?, ?)`, id, 'Resident', 'a', now);
      this.#exec(`INSERT INTO identities (issuer, sub, uid, created) VALUES (?, ?, ?, ?)`, issuer, sub, id, now);
      this.#applyLedger(grant({}, id, STARTER_KIT, 'starter').ledger);
      return bundleOf(id, 'created');
    });
  }

  /** 这个用户是否已绑 Passport（前端据此显示「登录」或已登录）。 */
  async isLinked(uid: string): Promise<boolean> {
    const id = checkUuid(uid, '用户');
    return this.#tx(() => !!this.#rows(`SELECT uid FROM identities WHERE uid = ?`, id)[0]);
  }

  async me(uid: string): Promise<UserBundle | null> {
    const id = checkUuid(uid, '用户');
    return this.#tx(() => this.#userBundle(id));
  }

  async listTowns(): Promise<TownView[]> {
    const builtins = await this.#loadBuiltins();
    return this.#tx(() => this.#compose(builtins));
  }

  async townDetail(slug: string): Promise<TownView | null> {
    if (typeof slug !== 'string' || !/^[a-z0-9][a-z0-9-]{1,30}$/.test(slug)) return null;
    const builtins = await this.#loadBuiltins();
    return this.#tx(() => this.#compose(builtins).find((town) => town.slug === slug) ?? null);
  }

  async apply(body: { name: string; contact: string; note: string }, ip: string): Promise<{ id: string; status: string }> {
    const name = checkLabel(body?.name, 1, 40, '社区名字');
    const contact = checkLabel(body?.contact, 1, 80, '联系方式');
    const note = checkNote(body?.note);
    const cleanIp = checkIp(ip);
    const id = crypto.randomUUID();
    const created = Date.now();
    this.#tx(() => {
      this.#consumeRate(cleanIp, created, APPLY_LIMIT, '申请太频繁，请一小时后再试');
      this.#exec(
        `INSERT INTO applications (id, name, contact, note, status, created, community_id) VALUES (?, ?, ?, ?, 'pending', ?, NULL)`,
        id, name, contact, note, created,
      );
    });
    return { id, status: 'pending' };
  }

  async approve(id: string): Promise<{ communityId: string; name: string; apiKey: string }> {
    const appId = checkUuid(id, '申请');
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    const apiKey = hex(bytes);
    const hash = await sha256Hex(apiKey);
    return this.#tx(() => {
      const row = this.#rows<{ name: string; status: string }>(`SELECT name, status FROM applications WHERE id = ?`, appId)[0];
      if (!row) throw new CodedError('not_found', '没有这张申请');
      if (String(row.status) !== 'pending') throw new CodedError('conflict', '这张申请已经处理过');
      const communityId = crypto.randomUUID();
      this.#exec(`INSERT INTO communities (id, name, api_key_hash) VALUES (?, ?, ?)`, communityId, String(row.name), hash);
      this.#exec(`UPDATE applications SET status = 'approved', community_id = ? WHERE id = ?`, communityId, appId);
      return { communityId, name: String(row.name), apiKey };
    });
  }

  async managerOf(uid: string): Promise<ManagerView> {
    const id = checkUuid(uid, '用户');
    return this.#tx(() => ({
      linked: !!this.#rows(`SELECT uid FROM identities WHERE uid = ?`, id)[0],
      communities: this.#rows<{ id: string; name: string }>(
        `SELECT c.id AS id, c.name AS name FROM community_admins a JOIN communities c ON c.id = a.community_id WHERE a.uid = ? ORDER BY c.name`, id,
      ).map((r) => ({ id: String(r.id), name: String(r.name) })),
    }));
  }

  /** 最新的在前，最多 200 张 */
  async listApplications(): Promise<ApplicationView[]> {
    return this.#tx(() => this.#rows<Record<string, SqlStorageValue>>(
      `SELECT id, name, contact, note, status, created, community_id FROM applications ORDER BY created DESC LIMIT 200`,
    ).map((r) => ({
      id: String(r.id), name: String(r.name), contact: String(r.contact), note: String(r.note), status: String(r.status),
      created: Number(r.created), communityId: r.community_id == null ? null : String(r.community_id),
    })));
  }

  async rejectApplication(id: string): Promise<{ id: string; status: 'rejected' }> {
    const appId = checkUuid(id, '申请');
    return this.#tx(() => {
      if (!this.#rows(`SELECT id FROM applications WHERE id = ?`, appId)[0]) throw new CodedError('not_found', '没有这张申请');
      if (this.#exec(`UPDATE applications SET status = 'rejected' WHERE id = ? AND status = 'pending'`, appId) !== 1) {
        throw new CodedError('conflict', '这张申请已经处理过');
      }
      return { id: appId, status: 'rejected' as const };
    });
  }

  async listCommunities(): Promise<CommunityView[]> {
    return this.#tx(() => {
      const admins = new Map<string, { uid: string; name: string }[]>();
      for (const r of this.#rows<Record<string, SqlStorageValue>>(
        `SELECT a.community_id AS cid, a.uid AS uid, u.name AS name FROM community_admins a JOIN users u ON u.id = a.uid ORDER BY a.created`,
      )) {
        const list = admins.get(String(r.cid)) ?? [];
        list.push({ uid: String(r.uid), name: String(r.name) });
        admins.set(String(r.cid), list);
      }
      const towns = new Map<string, string[]>();
      for (const r of this.#rows<Record<string, SqlStorageValue>>(`SELECT slug, community_id FROM towns ORDER BY slug`)) {
        const list = towns.get(String(r.community_id)) ?? [];
        list.push(String(r.slug));
        towns.set(String(r.community_id), list);
      }
      return this.#rows<{ id: string; name: string }>(`SELECT id, name FROM communities ORDER BY name`).map((c) => ({
        id: String(c.id), name: String(c.name), admins: admins.get(String(c.id)) ?? [], towns: towns.get(String(c.id)) ?? [],
      }));
    });
  }

  /** 指派社区管理员。对方必须是已绑 Passport 的用户（进后台本来就要登录）。重复指派不报错。 */
  async addCommunityAdmin(communityId: string, uid: string): Promise<{ communityId: string; uid: string; name: string }> {
    const cid = checkUuid(communityId, '社区');
    const id = checkUuid(uid, '用户');
    return this.#tx(() => {
      if (!this.#rows(`SELECT id FROM communities WHERE id = ?`, cid)[0]) throw new CodedError('not_found', '没有这个社区');
      const user = this.#rows<{ name: string }>(`SELECT name FROM users WHERE id = ?`, id)[0];
      if (!user) throw new CodedError('not_found', '没有这个用户');
      if (!this.#rows(`SELECT uid FROM identities WHERE uid = ?`, id)[0]) {
        throw new CodedError('conflict', '这个用户还没登录 iDoris Passport，先让他登录一次');
      }
      this.#exec(`INSERT OR IGNORE INTO community_admins (community_id, uid, created) VALUES (?, ?, ?)`, cid, id, Date.now());
      return { communityId: cid, uid: id, name: String(user.name) };
    });
  }

  async removeCommunityAdmin(communityId: string, uid: string): Promise<{ removed: boolean }> {
    const cid = checkUuid(communityId, '社区');
    const id = checkUuid(uid, '用户');
    return this.#tx(() => ({ removed: this.#exec(`DELETE FROM community_admins WHERE community_id = ? AND uid = ?`, cid, id) > 0 }));
  }

  async communityByKey(key: string): Promise<{ id: string; name: string } | null> {
    if (typeof key !== 'string' || key.length < 16 || key.length > 128) return null;
    const hash = await sha256Hex(key);
    const row = this.#rows<{ id: string; name: string }>(`SELECT id, name FROM communities WHERE api_key_hash = ?`, hash)[0];
    return row ? { id: String(row.id), name: String(row.name) } : null;
  }

  async createTown(communityId: string, town: { slug: string; name: string; specialty: string }): Promise<TownView> {
    const owner = checkUuid(communityId, '社区');
    const slug = checkSlug(town?.slug);
    const name = checkLabel(town?.name, 1, 40, '小镇名字');
    const specialty = canonSpecialty(town?.specialty);
    const builtins = await this.#loadBuiltins();
    return this.#tx(() => {
      if (!this.#rows(`SELECT id FROM communities WHERE id = ?`, owner)[0]) throw new CodedError('not_found', '没有这个社区');
      if (builtins.some((item) => item.slug === slug) || this.#rows(`SELECT slug FROM towns WHERE slug = ?`, slug)[0]) {
        throw new CodedError('conflict', '这个小镇代号已经有了');
      }
      const created = Date.now();
      this.#exec(
        `INSERT INTO towns (slug, community_id, name, specialty, created) VALUES (?, ?, ?, ?, ?)`,
        slug, owner, name, specialty, created,
      );
      return {
        slug, name, specialty, mapUrl: `/maps/${slug}/town.tmj`, online: 0, communityId: owner, doors: [],
      };
    });
  }

  async requestDoor(fromSlug: string, toSlug: string, entry: string, communityId: string): Promise<DoorView> {
    const from = checkSlug(fromSlug);
    const to = checkSlug(toSlug);
    const doorEntry = checkEntry(entry);
    const owner = checkUuid(communityId, '社区');
    if (from === to) throw new CodedError('bad_request', '不能给自己开一扇门');
    const builtins = await this.#loadBuiltins();
    return this.#tx(() => {
      this.#ownTown(from, owner, builtins);
      if (!this.#metaOf(to, builtins)) throw new CodedError('not_found', '对面的小镇不存在');
      const dup = this.#rows(
        `SELECT id FROM doors WHERE from_slug = ? AND to_slug = ? AND entry = ? AND status IN ('pending', 'open')`,
        from, to, doorEntry,
      )[0];
      if (dup) throw new CodedError('conflict', '这扇门已经申请过');
      const id = crypto.randomUUID();
      this.#exec(
        `INSERT INTO doors (id, from_slug, to_slug, entry, status) VALUES (?, ?, ?, ?, 'pending')`,
        id, from, to, doorEntry,
      );
      return { id, fromSlug: from, toSlug: to, entry: doorEntry, status: 'pending' };
    });
  }

  async acceptDoor(id: string, communityId: string): Promise<DoorView> {
    const doorId = checkUuid(id, '门');
    const owner = checkUuid(communityId, '社区');
    const builtins = await this.#loadBuiltins();
    return this.#tx(() => {
      const row = this.#rows<DoorRow>(`SELECT id, from_slug, to_slug, entry, status FROM doors WHERE id = ?`, doorId)[0];
      if (!row) throw new CodedError('not_found', '没有这扇门');
      if (String(row.status) !== 'pending') throw new CodedError('conflict', '这扇门已经处理过');
      this.#ownTown(String(row.to_slug), owner, builtins);
      const wrote = this.#exec(`UPDATE doors SET status = 'open' WHERE id = ? AND status = 'pending'`, doorId);
      if (wrote !== 1) throw new CodedError('conflict', '这扇门已经处理过');
      return doorView({ ...row, status: 'open' });
    });
  }

  async listDoors(): Promise<DoorView[]> {
    return this.#tx(() => this.#rows<DoorRow>(`SELECT id, from_slug, to_slug, entry, status FROM doors ORDER BY rowid`).map(doorView));
  }

  /** 改小镇的名字 / 特产。只改 towns 表里的社区小镇；内置小镇 409；不在 scope 里 403。 */
  async updateTown(slug: string, patch: { name?: unknown; specialty?: unknown }, scope: string[] | 'all'): Promise<TownView> {
    const code = checkSlug(slug);
    const name = patch?.name === undefined ? undefined : checkLabel(patch.name, 1, 40, '小镇名字');
    const specialty = patch?.specialty === undefined ? undefined : canonSpecialty(patch.specialty);
    if (name === undefined && specialty === undefined) throw new CodedError('bad_request', '要改什么？给 name 或 specialty');
    const builtins = await this.#loadBuiltins();
    return this.#tx(() => {
      const row = this.#rows<{ community_id: string }>(`SELECT community_id FROM towns WHERE slug = ?`, code)[0];
      if (!row) {
        if (!builtins.some((item) => item.slug === code)) throw new CodedError('not_found', '没有这个小镇');
        if (scope !== 'all') throw new CodedError('forbidden', '内置小镇只有平台管理员能管');
        throw new CodedError('conflict', '内置小镇不能在这里改');
      }
      if (scope !== 'all' && !scope.includes(String(row.community_id))) throw new CodedError('forbidden', '这个小镇不属于你管理的社区');
      if (name !== undefined) this.#exec(`UPDATE towns SET name = ? WHERE slug = ?`, name, code);
      if (specialty !== undefined) this.#exec(`UPDATE towns SET specialty = ? WHERE slug = ?`, specialty, code);
      const view = this.#compose(builtins).find((town) => town.slug === code);
      if (!view) throw new CodedError('not_found', '没有这个小镇');
      return view;
    });
  }

  /** 后台接受门：接受方要能管 to_slug 那个小镇；平台管理员（'all'）可以接受指向内置小镇的门。 */
  async acceptDoorManaged(id: string, scope: string[] | 'all'): Promise<DoorView> {
    const doorId = checkUuid(id, '门');
    const builtins = await this.#loadBuiltins();
    return this.#tx(() => {
      const row = this.#rows<DoorRow>(`SELECT id, from_slug, to_slug, entry, status FROM doors WHERE id = ?`, doorId)[0];
      if (!row) throw new CodedError('not_found', '没有这扇门');
      if (scope !== 'all') {
        const owner = this.#rows<{ community_id: string }>(`SELECT community_id FROM towns WHERE slug = ?`, String(row.to_slug))[0];
        if (!owner || !scope.includes(String(owner.community_id))) throw new CodedError('forbidden', '只有对面小镇的管理员能接受这扇门');
      } else if (!this.#metaOf(String(row.to_slug), builtins)) {
        throw new CodedError('not_found', '对面的小镇不存在');
      }
      if (String(row.status) !== 'pending') throw new CodedError('conflict', '这扇门已经处理过');
      if (this.#exec(`UPDATE doors SET status = 'open' WHERE id = ? AND status = 'pending'`, doorId) !== 1) {
        throw new CodedError('conflict', '这扇门已经处理过');
      }
      return doorView({ ...row, status: 'open' });
    });
  }

  /** 重置社区 API key：只存哈希，旧 key 立即作废。 */
  async rotateCommunityKey(communityId: string): Promise<{ communityId: string; apiKey: string }> {
    const cid = checkUuid(communityId, '社区');
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    const apiKey = hex(bytes);
    const hash = await sha256Hex(apiKey);
    return this.#tx(() => {
      if (this.#exec(`UPDATE communities SET api_key_hash = ? WHERE id = ?`, hash, cid) < 1) throw new CodedError('not_found', '没有这个社区');
      return { communityId: cid, apiKey };
    });
  }

  async market(): Promise<{ offers: OfferView[] }> {
    return this.#tx(() => ({
      offers: this.#rows<OfferRow>(
        `SELECT id, uid, give_item, give_qty, want_item, want_qty, town, status, created
         FROM offers WHERE status = 'open' ORDER BY created, id LIMIT 200`,
      ).map(offerView),
    }));
  }

  async createOffer(uid: string, give: string, giveQty: number, want: string, wantQty: number, town: string): Promise<{ offer: OfferView; inventory: { [item: string]: number } }> {
    const id = checkUuid(uid, '用户');
    checkMove(id, give, giveQty, 'offer-hold');
    checkMove(id, want, wantQty, 'offer-pay');
    const townSlug = town === '' ? '' : checkSlug(town);
    const builtins = await this.#loadBuiltins();
    return this.#tx(() => {
      if (!this.#rows(`SELECT id FROM users WHERE id = ?`, id)[0]) throw new CodedError('not_found', '没有这个用户');
      if (townSlug && !this.#metaOf(townSlug, builtins)) throw new CodedError('not_found', '没有这个小镇');
      const frozen = freezeOffer(this.#balances([id]), id, give, giveQty);
      this.#mustOk(frozen);
      const offerId = crypto.randomUUID();
      const created = Date.now();
      this.#exec(
        `INSERT INTO offers (id, uid, give_item, give_qty, want_item, want_qty, town, status, created)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
        offerId, id, give, giveQty, want, wantQty, townSlug, created,
      );
      this.#applyLedger(frozen.ledger, created);
      return {
        offer: { id: offerId, uid: id, give, giveQty, want, wantQty, town: townSlug, status: 'open', created },
        inventory: this.#bag(id),
      };
    });
  }

  async takeOffer(uid: string, offerId: string): Promise<{ offer: OfferView; inventory: { [item: string]: number } }> {
    const buyer = checkUuid(uid, '用户');
    const id = checkUuid(offerId, '挂单');
    return this.#tx(() => {
      const row = this.#rows<OfferRow>(
        `SELECT id, uid, give_item, give_qty, want_item, want_qty, town, status, created FROM offers WHERE id = ?`, id,
      )[0];
      if (!row) throw new CodedError('not_found', '没有这张挂单');
      const settled = settleOffer(this.#balances([buyer, String(row.uid)]), termsOf(row), buyer);
      this.#mustOk(settled);
      const wrote = this.#exec(`UPDATE offers SET status = 'taken' WHERE id = ? AND status = 'open'`, id);
      if (wrote !== 1) throw new CodedError('conflict', '挂单已经结束');
      this.#applyLedger(settled.ledger);
      return { offer: offerView({ ...row, status: 'taken' }), inventory: this.#bag(buyer) };
    });
  }

  async sell(uid: string, item: string, qty: number): Promise<{ item: string; qty: number; coins: number; inventory: { [item: string]: number } }> {
    const id = checkUuid(uid, '用户');
    return this.#tx(() => {
      if (!this.#rows(`SELECT id FROM users WHERE id = ?`, id)[0]) throw new CodedError('not_found', '没有这个用户');
      const sold = sellToStation(this.#balances([id]), id, item, qty);
      this.#mustOk(sold);
      this.#applyLedger(sold.ledger);
      const coins = sold.ledger.reduce((sum, row) => sum + (row.item === 'coin' ? row.delta : 0), 0);
      return { item, qty, coins, inventory: this.#bag(id) };
    });
  }

  async buyAtStation(uid: string, item: string, qty: number, townSlug: string): Promise<{ item: string; qty: number; coins: number; inventory: { [item: string]: number } }> {
    const id = checkUuid(uid, '用户');
    if (typeof townSlug !== 'string') throw new CodedError('bad_request', '小镇代号不合法');
    const price = stationPrice(item, townSlug);
    if (price == null || typeof item !== 'string') throw new CodedError('bad_request', '收购站不卖这个');
    // 只记种类名（stone / tulip）：长 slug 时 ledgerReason 截到 41 字符，带 mat: 或 seed: 前缀会把种类截掉（#20 评审 L1）
    const reason = item.startsWith('seed:') && Object.hasOwn(SEED_PRICE, item.slice(5))
      ? ledgerReason('seed', townSlug, item.slice(5))
      : ledgerReason('mat', townSlug, item.slice(4));
    return this.#tx(() => {
      if (!this.#rows(`SELECT id FROM users WHERE id = ?`, id)[0]) throw new CodedError('not_found', '没有这个用户');
      const bought = buyFromStation(this.#balances([id]), id, item, qty, price);
      this.#mustOk(bought);
      this.#applyLedger(bought.ledger.map((row) => ({ ...row, reason })));
      return { item, qty, coins: price * qty, inventory: this.#bag(id) };
    });
  }

  async cancelOffer(uid: string, offerId: string): Promise<{ offer: OfferView; inventory: { [item: string]: number } }> {
    const idUser = checkUuid(uid, '用户');
    const id = checkUuid(offerId, '挂单');
    return this.#tx(() => {
      const row = this.#rows<OfferRow>(
        `SELECT id, uid, give_item, give_qty, want_item, want_qty, town, status, created FROM offers WHERE id = ?`, id,
      )[0];
      if (!row) throw new CodedError('not_found', '没有这张挂单');
      const released = releaseOffer(this.#balances([idUser]), termsOf(row), idUser);
      this.#mustOk(released);
      const wrote = this.#exec(`UPDATE offers SET status = 'cancelled' WHERE id = ? AND status = 'open'`, id);
      if (wrote !== 1) throw new CodedError('conflict', '挂单已经结束');
      this.#applyLedger(released.ledger);
      return { offer: offerView({ ...row, status: 'cancelled' }), inventory: this.#bag(idUser) };
    });
  }
}

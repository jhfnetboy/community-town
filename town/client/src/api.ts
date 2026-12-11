// HTTP API 封装与会话存储（localStorage）。接口形状见 docs/DESIGN-town-runtime.md 第 5 节。
import { CROPS, MATERIALS } from '../../shared/items';
import { hasKey, t } from './i18n';

export interface User { id: string; name: string; skin: string }
export interface Stored { token: string; user: User }
const KEY = 'ct.session';

export function loadSession(): Stored | null {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Stored | null;
    if (s && typeof s.token === 'string' && s.user && typeof s.user.id === 'string') return s;
  } catch { /* 当作没有 */ }
  return null;
}
export const saveSession = (s: Stored): void => localStorage.setItem(KEY, JSON.stringify(s));
export const clearSession = (): void => localStorage.removeItem(KEY);

export class ApiError extends Error {
  constructor(public status: number, msg: string) { super(msg); }
}

export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  const s = loadSession();
  if (s) headers.Authorization = `Bearer ${s.token}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch(path, { method: opts.method ?? 'GET', headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  let data: unknown = null;
  try { data = await r.json(); } catch { /* 空响应 */ }
  if (!r.ok) {
    const o = (data ?? {}) as Record<string, unknown>;
    if (r.status === 401) clearSession();
    throw new ApiError(r.status, String((typeof o.error === 'object' && o.error ? (o.error as { message?: string }).message : o.error) ?? o.msg ?? o.message ?? t('err.request', { status: r.status })));
  }
  return data as T;
}

export async function createSession(name: string, skin: string): Promise<Stored> {
  const r = await api<{ token: string; user: User }>('/api/session', { method: 'POST', body: { name, skin } });
  const s = { token: r.token, user: r.user };
  saveSession(s);
  return s;
}

// ───── 返回值规整（后端字段名可能是 snake_case 或 camelCase，两种都认）─────
export interface TownItem { slug: string; name: string; specialty: string | null; online: number }
export async function fetchTowns(): Promise<TownItem[]> {
  const r = await api<unknown>('/api/towns');
  const arr = Array.isArray(r) ? r : ((r as { towns?: unknown[] })?.towns ?? []);
  return (arr as Record<string, unknown>[]).map((t) => ({
    slug: String(t.slug), name: String(t.name ?? t.slug),
    specialty: typeof t.specialty === 'string' && t.specialty ? t.specialty : null,
    online: Number(t.online ?? 0) || 0,
  }));
}

/** 当前用户的身份：是不是管理员、有没有绑 iDoris Passport（读 /api/me）；没登录或出错都当 false */
export async function fetchAccount(): Promise<{ admin: boolean; linked: boolean }> {
  try {
    const me = (await api<Record<string, unknown>>('/api/me')) ?? {};
    return { admin: me.admin === true, linked: me.linked === true };
  } catch { return { admin: false, linked: false }; }
}

/**
 * 退出登录：只是让这个浏览器忘掉会话令牌（令牌是无状态的 HMAC，服务端不记录、也撤销不了，到期自然失效）。
 * 账号、地、背包都还在服务端，再登录就回来。
 */
export const signOut = (): void => clearSession();

/**
 * 用 iDoris Passport 登录：服务端返回授权地址后整页跳过去，登录完回到当前页面。
 * 带着当前游客的令牌（api() 自动加），首次登录会绑定这个游客。
 */
export async function startPassportLogin(): Promise<void> {
  const r = await api<{ url: string }>('/api/auth/start', { method: 'POST', body: { return: location.pathname + location.hash } });
  location.assign(r.url);
}

export type Inventory = Record<string, number>;
export async function fetchInventory(): Promise<Inventory> {
  const r = (await api<Record<string, unknown>>('/api/me')) ?? {};
  const raw = r.inventory ?? r.items ?? r.bag ?? {};
  const inv: Inventory = {};
  if (Array.isArray(raw)) {
    for (const e of raw as Record<string, unknown>[]) {
      const id = String(e.item ?? e.id ?? ''), q = Number(e.qty ?? e.n ?? e.count ?? 0);
      if (id && q > 0) inv[id] = q;
    }
  } else if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) if (Number(v) > 0) inv[k] = Number(v);
  }
  return inv;
}

export interface Offer { id: string; uid: string; give: string; giveQty: number; want: string; wantQty: number; town?: string }
export async function fetchMarket(): Promise<Offer[]> {
  const r = await api<unknown>('/api/market');
  const arr = Array.isArray(r) ? r : ((r as { offers?: unknown[] })?.offers ?? []);
  return (arr as Record<string, unknown>[])
    .filter((o) => !o.status || o.status === 'open')
    .map((o) => ({
      id: String(o.id), uid: String(o.uid ?? o.seller ?? ''),
      give: String(o.give ?? o.give_item), giveQty: Number(o.giveQty ?? o.give_qty),
      want: String(o.want ?? o.want_item), wantQty: Number(o.wantQty ?? o.want_qty),
      town: typeof o.town === 'string' ? o.town : undefined,
    }));
}

/** 作物名（按当前语言）；不认识的 id 原样返回 */
export function cropName(id: string): string { return hasKey(`crop.${id}`) ? t(`crop.${id}`) : id; }
/** 物品名（不带 emoji）。seed:<作物> 用「{crop} 种子」模板，crop:<作物> 就是作物名。 */
function itemName(id: string): string {
  if (id.startsWith('seed:')) return t('item.seed', { crop: cropName(id.slice(5)) });
  if (id.startsWith('crop:')) return cropName(id.slice(5));
  const k = `item.${id.replace(':', '.')}`;
  return hasKey(k) ? t(k) : id;
}
/** 物品显示名，作物和建材带 emoji */
export function itemLabel(id: string): string {
  const crop = id.startsWith('seed:') || id.startsWith('crop:') ? CROPS[id.slice(id.indexOf(':') + 1)] : undefined;
  const mark = crop?.emoji ?? MATERIALS[id]?.emoji;
  return `${mark ? mark + ' ' : id === 'coin' ? '🪙 ' : ''}${itemName(id)}`;
}
/** 收购站卖收获物（服务端裁决，返回卖完后的整个背包） */
export const sellCrop = (item: string, qty: number) =>
  api<{ item: string; qty: number; coins: number; inventory: Inventory }>('/api/station/sell', { method: 'POST', body: { item, qty } });
/** 特产字段（seed:tulip 或 tulip）转显示文字 */
export function specialtyLabel(s: string | null): string {
  if (!s) return '';
  const c = CROPS[s.replace(/^(seed|crop):/, '')];
  return c ? `${c.emoji} ${cropName(c.id)}` : s;
}

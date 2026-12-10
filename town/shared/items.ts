// 物品与作物表。前后端共用；服务端以此裁决，客户端只用来显示。
// 物品 id：seed:<作物> 种子、crop:<作物> 收获物、stone:<种类>、mat:<建材>、fertilizer。

export interface Crop { id: string; name: string; emoji: string; growMs: number; yield: number; specialtyYield: number; sellPrice: number }

export const CROPS: Record<string, Crop> = {
  tulip:      { id: 'tulip',      name: '郁金香', emoji: '🌷', growMs: 2 * 60_000,  yield: 2, specialtyYield: 4, sellPrice: 3 },
  sunflower:  { id: 'sunflower',  name: '向日葵', emoji: '🌻', growMs: 3 * 60_000,  yield: 2, specialtyYield: 4, sellPrice: 4 },
  rose:       { id: 'rose',       name: '玫瑰',   emoji: '🌹', growMs: 5 * 60_000,  yield: 2, specialtyYield: 4, sellPrice: 6 },
  strawberry: { id: 'strawberry', name: '草莓',   emoji: '🍓', growMs: 4 * 60_000,  yield: 3, specialtyYield: 5, sellPrice: 4 },
  carrot:     { id: 'carrot',     name: '胡萝卜', emoji: '🥕', growMs: 2 * 60_000,  yield: 3, specialtyYield: 5, sellPrice: 3 },
  pumpkin:    { id: 'pumpkin',    name: '南瓜',   emoji: '🎃', growMs: 10 * 60_000, yield: 1, specialtyYield: 3, sellPrice: 12 },
};

export interface Material { id: string; emoji: string }

/** 建材。收购站不收，也不能拿来买地；集市能交易，因为 id 在 ITEM_NAMES 里。 */
export const MATERIALS: Record<string, Material> = {
  'mat:stone': { id: 'mat:stone', emoji: '🪨' },
  'mat:wood': { id: 'mat:wood', emoji: '🪵' },
  'mat:paper': { id: 'mat:paper', emoji: '📦' },
};
/** 收购站标价。特产镇对自家那一种减半。 */
export const MATERIAL_PRICE = 8;
export const MATERIAL_SPECIALTY_PRICE = 4;
/** 小镇 slug → 该镇便宜的建材。不在表里的社区小镇按原价。 */
export const MATERIAL_SPECIALTY: Record<string, string> = {
  'little-town': 'mat:stone',
  'pixel-island': 'mat:wood',
  'paper-island': 'mat:paper',
};

export const ITEM_NAMES: Record<string, string> = {
  coin: '金币', fertilizer: '肥料', 'stone:granite': '花岗岩', 'stone:marble': '大理石', 'stone:jade': '玉石',
  'mat:stone': '石头', 'mat:wood': '木头', 'mat:paper': '纸砖',
  ...Object.fromEntries(Object.values(CROPS).flatMap((c) => [[`seed:${c.id}`, `${c.name}种子`], [`crop:${c.id}`, c.name]])),
};
export const isItem = (id: string) => Object.hasOwn(ITEM_NAMES, id);
export const seedOf = (item: string) => (item.startsWith('seed:') && CROPS[item.slice(5)] ? item.slice(5) : null);
/** 不是建材返回 null；是该镇特产返回特价，否则原价。 */
export function materialPrice(item: string, townSlug: string): number | null {
  // 用 hasOwn：`in` 会把 constructor、toString 这类原型属性也当成建材
  if (typeof item !== 'string' || !Object.hasOwn(MATERIALS, item)) return null;
  return MATERIAL_SPECIALTY[townSlug] === item ? MATERIAL_SPECIALTY_PRICE : MATERIAL_PRICE;
}
/**
 * 收购站的种子价（金币 / 颗），按作物 id。
 * 每颗都低于该作物的普通产量 × 收购价，种出来卖掉一定比买种子赚。
 */
export const SEED_PRICE: Record<string, number> = {
  tulip: 2,
  carrot: 3,
  sunflower: 3,
  strawberry: 4,
  rose: 4,
  pumpkin: 4,
};
/** 收购站卖价。建材走 materialPrice；seed:<已知作物> 走 SEED_PRICE；其余返回 null。 */
export function stationPrice(item: string, townSlug: string): number | null {
  if (typeof item !== 'string') return null;
  const mat = materialPrice(item, townSlug);
  if (mat != null) return mat;
  if (!item.startsWith('seed:')) return null;
  const crop = item.slice(5);
  // 用 hasOwn：seed:constructor 这类原型名不能有价
  if (!Object.hasOwn(SEED_PRICE, crop)) return null;
  return SEED_PRICE[crop];
}
/** 收购价。只认 crop:<已知作物>，种子、肥料、石头、建材、金币都没有价。 */
export const sellPriceOf = (item: string): number | null => {
  if (!item.startsWith('crop:')) return null;
  return CROPS[item.slice(5)]?.sellPrice ?? null;
};
/** 买地的标价（金币）。商店不卖。 */
export const PLOT_PRICE = { garden: 30, lot: 100 } as const;
/**
 * 买一块地要付多少。kind 不是菜地/建房地 → null。
 * pay 为 coin → 标价那么多金币；pay 为有收购价的 crop:* → 向上取整的个数；别的付款不行。
 */
export function plotCost(kind: string, pay: string): { item: string; qty: number } | null {
  if (kind !== 'garden' && kind !== 'lot') return null;
  const price = PLOT_PRICE[kind];
  if (pay === 'coin') return { item: 'coin', qty: price };
  const sell = sellPriceOf(pay);
  if (sell == null || sell <= 0) return null;
  return { item: pay, qty: Math.ceil(price / sell) };
}
/** 新用户的新手包。只在首次建号时发，老用户不补。 */
export const STARTER_KIT: Record<string, number> = { 'seed:tulip': 3, 'seed:carrot': 3, fertilizer: 1, coin: 50 };
/** 作物的生长阶段 0..3（3 = 成熟） */
export const stageOf = (plantedAt: number, readyAt: number, now: number) =>
  now >= readyAt ? 3 : Math.min(2, Math.floor(((now - plantedAt) / Math.max(1, readyAt - plantedAt)) * 3));

// 物品与作物表。前后端共用；服务端以此裁决，客户端只用来显示。
// 物品 id：seed:<作物> 种子、crop:<作物> 收获物、stone:<种类>、fertilizer。

export interface Crop { id: string; name: string; emoji: string; growMs: number; yield: number; specialtyYield: number }

export const CROPS: Record<string, Crop> = {
  tulip:      { id: 'tulip',      name: '郁金香', emoji: '🌷', growMs: 2 * 60_000,  yield: 2, specialtyYield: 4 },
  sunflower:  { id: 'sunflower',  name: '向日葵', emoji: '🌻', growMs: 3 * 60_000,  yield: 2, specialtyYield: 4 },
  rose:       { id: 'rose',       name: '玫瑰',   emoji: '🌹', growMs: 5 * 60_000,  yield: 2, specialtyYield: 4 },
  strawberry: { id: 'strawberry', name: '草莓',   emoji: '🍓', growMs: 4 * 60_000,  yield: 3, specialtyYield: 5 },
  carrot:     { id: 'carrot',     name: '胡萝卜', emoji: '🥕', growMs: 2 * 60_000,  yield: 3, specialtyYield: 5 },
  pumpkin:    { id: 'pumpkin',    name: '南瓜',   emoji: '🎃', growMs: 10 * 60_000, yield: 1, specialtyYield: 3 },
};

export const ITEM_NAMES: Record<string, string> = {
  fertilizer: '肥料', 'stone:granite': '花岗岩', 'stone:marble': '大理石', 'stone:jade': '玉石',
  ...Object.fromEntries(Object.values(CROPS).flatMap((c) => [[`seed:${c.id}`, `${c.name}种子`], [`crop:${c.id}`, c.name]])),
};
export const isItem = (id: string) => id in ITEM_NAMES;
export const seedOf = (item: string) => (item.startsWith('seed:') && CROPS[item.slice(5)] ? item.slice(5) : null);
/** 新用户的新手包 */
export const STARTER_KIT: Record<string, number> = { 'seed:tulip': 3, 'seed:carrot': 3, fertilizer: 1 };
/** 作物的生长阶段 0..3（3 = 成熟） */
export const stageOf = (plantedAt: number, readyAt: number, now: number) =>
  now >= readyAt ? 3 : Math.min(2, Math.floor(((now - plantedAt) / Math.max(1, readyAt - plantedAt)) * 3));

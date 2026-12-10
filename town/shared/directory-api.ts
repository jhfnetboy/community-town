// Directory Durable Object 对 TownRoom 开放的 RPC 接口（Durable Object RPC）。
// 实现在 worker/src/directory.ts；TownRoom 通过 env.DIRECTORY.get(idFromName('directory')) 调用。

export interface TownMeta { slug: string; name: string; specialty: string | null; mapUrl: string }

export interface DirectoryRpc {
  /** 小镇信息；不存在返回 null。内置小镇（随代码发布的）也要能查到。 */
  town(slug: string): Promise<TownMeta | null>;
  /** 扣物品：数量不够返回 false，不扣。成功写账本。 */
  take(uid: string, item: string, qty: number, reason: string): Promise<boolean>;
  /** 加物品，写账本。 */
  give(uid: string, item: string, qty: number, reason: string): Promise<void>;
  /**
   * 一次扣多种物品。全部够才扣，不够返回 false，一种都不动。
   * 空对象返回 true。
   */
  takeItems(uid: string, items: { [item: string]: number }, reason: string): Promise<boolean>;
  /** 一次加多种物品，写账本。空对象直接返回。 */
  giveItems(uid: string, items: { [item: string]: number }, reason: string): Promise<void>;
  /** 某人当前的背包。 */
  inventory(uid: string): Promise<{ [item: string]: number }>;
  /** 在线人数上报（TownRoom 在人数变化时调，用于小镇列表） */
  reportOnline(slug: string, online: number): Promise<void>;
  /**
   * 在收购站买建材或种子。价格由服务端按小镇和物品计算，调用方给的价格不算数。
   * coins 是花掉的金币（正数）。金币不够抛错，消息里带「金币不够」。
   */
  buyAtStation(uid: string, item: string, qty: number, townSlug: string): Promise<{ item: string; qty: number; coins: number; inventory: { [item: string]: number } }>;
}

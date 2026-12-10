// 实时协议：浏览器 ↔ TownRoom Durable Object，JSON over WebSocket。
// 设计见 docs/DESIGN-town-runtime.md 第 3 节。这个文件是前后端的约定，改动要两边一起改。
// 坐标单位为像素（整数）；方向 d：0 下、1 左、2 右、3 上。
import type { BuildBlock } from './build';

export type Dir = 0 | 1 | 2 | 3;
export type Viewport = [x0: number, y0: number, x1: number, y1: number];

/** 常量：借鉴 WorkAdventure 的默认值（思路，不是代码）。 */
export const TILE = 32;
export const ZONE_PX = 320;              // 视野区块边长
export const MAX_VIEW_ZONES = 12;        // 视口最多覆盖 12×12 个区块，超出围绕中心裁剪
export const MOVE_SEND_MS = 200;         // 客户端移动中最多每 200ms 发一次
export const BATCH_MS = 100;             // 服务端合批间隔
export const SPEED_PX_S = 240;           // 速度上限（像素/秒）
export const GROUP_MIN_DIST = 64;        // 两个落单的人成组的距离
export const GROUP_RADIUS = 48;          // 加入已有组 / 离组的半径（以质心计）
export const MAX_PER_GROUP = 4;
export const CHAT_MAX = 300;
export const SIG_MAX = 16 * 1024;
/** 身体脚下中点：角色坐标 (x, y) 是精灵的中下部，判断所在格用 (x, y + FOOT_DY)。 */
export const FOOT_DY = 8;

// ───────────── 客户端 → 服务端 ─────────────
export type ClientMsg =
  | { t: 'mv'; x: number; y: number; d: Dir; m: 0 | 1; vp: Viewport }
  | { t: 'chat'; text: string; scope: 'town' | 'group' }
  | { t: 'sig'; to: string; data: unknown }
  | { t: 'plot'; op: 'claim' | 'plant' | 'harvest'; plot: string; item?: string }
  | { t: 'buy'; item: string; qty: number }
  /** 盖房（见 shared/build.ts）。place 放一块，erase 拆一块（只能拆该列最上面那块） */
  | { t: 'build'; op: 'place'; plot: string; cell: number; kind: string; rot?: 0 | 1 | 2 | 3; style?: number }
  | { t: 'build'; op: 'erase'; plot: string; cell: number }
  | { t: 'emote'; e: string }
  | { t: 'ping' };

// ───────────── 服务端 → 客户端 ─────────────
export interface PlotState {
  id: string;
  /** 地块矩形，像素 */
  x: number; y: number; w: number; h: number;
  kind: 'garden' | 'lot' | 'shop';
  owner: string | null;        // 用户 id
  ownerName: string | null;
  crop: string | null;         // 作物 id，例如 'tulip'
  plantedAt: number | null;    // 毫秒时间戳
  readyAt: number | null;      // 成熟时间
}

export interface PlayerInfo { id: string; name: string; skin: string }

export type Ev =
  | { k: 'j'; id: string; name: string; skin: string; x: number; y: number; d: Dir; m: 0 | 1 }
  | { k: 'm'; id: string; x: number; y: number; d: Dir; m: 0 | 1 }
  | { k: 'l'; id: string }
  | { k: 'g'; gid: string | null; members: { id: string; name: string }[] }
  | { k: 'c'; id: string; name: string; text: string; scope: 'town' | 'group' }
  | { k: 's'; from: string; data: unknown }
  | { k: 'p'; plot: PlotState }
  | { k: 'x'; x: number; y: number }
  | { k: 'em'; id: string; e: string }
  | { k: 'n'; text: string }
  | { k: 'bag'; inventory: { [item: string]: number } }
  /** 有人放了一块（广播给全镇） */
  | { k: 'bd'; block: BuildBlock }
  /** 有人拆了一块（广播给全镇） */
  | { k: 'bx'; plot: string; cell: number };

export type ServerMsg =
  | { t: 'welcome'; you: PlayerInfo; slug: string; mapUrl: string; spawn: { x: number; y: number; d: Dir }; plots: PlotState[]; online: number; blocks: BuildBlock[] }
  | { t: 'b'; e: Ev[] }
  | { t: 'err'; code: string; msg: string };

/** WebSocket 地址：/ws/<slug>?token=<令牌>&entry=<入口名> */
export const wsPath = (slug: string) => `/ws/${encodeURIComponent(slug)}`;
export const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,30}$/;

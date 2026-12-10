// Tiled 地图（.tmj，JSON）解析：前后端共用，零依赖。
// 沿用 WorkAdventure 的地图属性约定（数据格式，不是代码）：
//   图块属性 collides=true          → 该格挡路（隐藏的层也算）
//   名为 start 的层 / 层属性 startLayer=true → 入口，层名即入口名
//   层属性 exitUrl                  → 出口，层上有图块的格子踩上去就跳转
//   层属性或 area 对象属性 silent=true → 静音区（不成组）
//   名为 floorLayer 的对象层        → 角色画在它和它之前的层之上
//   名为 plots 的对象层             → 地块（矩形对象，name 为地块 id，可选属性 kind=garden|lot|shop）

export interface TmjProperty { name: string; type?: string; value: unknown }
export interface TmjObject { id: number; name?: string; class?: string; type?: string; x: number; y: number; width?: number; height?: number; properties?: TmjProperty[] }
export interface TmjLayer {
  id?: number; name: string; type: 'tilelayer' | 'objectgroup' | 'imagelayer' | 'group';
  visible?: boolean; width?: number; height?: number; data?: number[] | string; encoding?: string; compression?: string;
  objects?: TmjObject[]; layers?: TmjLayer[]; properties?: TmjProperty[];
}
export interface TmjTileset { firstgid: number; tiles?: { id: number; properties?: TmjProperty[] }[]; [k: string]: unknown }
export interface Tmj { width: number; height: number; tilewidth: number; tileheight: number; layers: TmjLayer[]; tilesets: TmjTileset[]; properties?: TmjProperty[] }

export interface Rect { x: number; y: number; w: number; h: number }
export interface ParsedMap {
  cols: number; rows: number; tile: number;
  /** 每格一个字节：1 挡路，0 可走。下标 row * cols + col */
  blocked: Uint8Array;
  /** 入口名 → 格子下标列表 */
  entries: Map<string, number[]>;
  /** 出口：格子下标 → 目标地址（原样，未换算） */
  exits: Map<number, string>;
  /** 静音格 */
  silent: Uint8Array;
  plots: { id: string; kind: 'garden' | 'lot' | 'shop'; rect: Rect }[];
  /** 地图属性 */
  props: Record<string, unknown>;
}

const GID_MASK = 0x1fffffff; // 去掉翻转标志位
const propsOf = (p?: TmjProperty[]): Record<string, unknown> => Object.fromEntries((p ?? []).map((x) => [x.name, x.value]));

/** 展开图层组，保持从下到上的顺序 */
export function flatLayers(layers: TmjLayer[]): TmjLayer[] {
  const out: TmjLayer[] = [];
  for (const l of layers) {
    if (l.type === 'group') out.push(...flatLayers(l.layers ?? []));
    else out.push(l);
  }
  return out;
}

function layerData(l: TmjLayer, n: number): number[] {
  if (Array.isArray(l.data)) return l.data;
  if (typeof l.data === 'string' && l.encoding === 'base64' && !l.compression) {
    const bin = atob(l.data);
    const out = new Array<number>(n).fill(0);
    for (let i = 0; i < n && i * 4 + 3 < bin.length; i++)
      out[i] = (bin.charCodeAt(i * 4) | (bin.charCodeAt(i * 4 + 1) << 8) | (bin.charCodeAt(i * 4 + 2) << 16) | (bin.charCodeAt(i * 4 + 3) << 24)) >>> 0;
    return out;
  }
  if (l.data !== undefined) throw new Error(`layer "${l.name}": only CSV/array or uncompressed base64 tile data is supported`);
  return [];
}

export function parseTmj(map: Tmj): ParsedMap {
  const cols = map.width, rows = map.height, tile = map.tilewidth, n = cols * rows;
  if (!(cols > 0 && rows > 0 && tile > 0) || cols * rows > 1_000_000) throw new Error('bad map size');
  // 哪些 gid 带 collides
  const collides = new Set<number>();
  for (const ts of map.tilesets ?? []) for (const t of ts.tiles ?? []) if (propsOf(t.properties).collides === true) collides.add(ts.firstgid + t.id);

  const blocked = new Uint8Array(n), silent = new Uint8Array(n);
  const entries = new Map<string, number[]>(), exits = new Map<number, string>();
  const plots: ParsedMap['plots'] = [];
  const cellsOf = (data: number[]) => { const c: number[] = []; for (let i = 0; i < n; i++) if ((data[i]! & GID_MASK) !== 0) c.push(i); return c; };

  for (const l of flatLayers(map.layers)) {
    const p = propsOf(l.properties);
    if (l.type === 'tilelayer') {
      const data = layerData(l, n);
      for (let i = 0; i < n; i++) { const g = (data[i] ?? 0) & GID_MASK; if (g && collides.has(g)) blocked[i] = 1; }
      if (l.name === 'start' || p.startLayer === true) entries.set(l.name, cellsOf(data));
      if (typeof p.exitUrl === 'string' && p.exitUrl) for (const c of cellsOf(data)) exits.set(c, p.exitUrl);
      if (p.silent === true) for (const c of cellsOf(data)) silent[c] = 1;
    } else if (l.type === 'objectgroup') {
      for (const o of l.objects ?? []) {
        const op = propsOf(o.properties);
        const rect = { x: Math.round(o.x), y: Math.round(o.y), w: Math.round(o.width ?? 0), h: Math.round(o.height ?? 0) };
        if (l.name === 'plots' && o.name && rect.w > 0 && rect.h > 0) plots.push({ id: o.name, kind: op.kind === 'shop' ? 'shop' : op.kind === 'lot' ? 'lot' : 'garden', rect });
        if ((o.class === 'area' || o.type === 'area') && op.silent === true) {
          for (let r = Math.floor(rect.y / tile); r < Math.ceil((rect.y + rect.h) / tile); r++)
            for (let c = Math.floor(rect.x / tile); c < Math.ceil((rect.x + rect.w) / tile); c++)
              if (r >= 0 && c >= 0 && r < rows && c < cols) silent[r * cols + c] = 1;
        }
      }
    }
  }
  return { cols, rows, tile, blocked, entries, exits, silent, plots, props: propsOf(map.properties) };
}

/** 像素坐标所在格下标；出界返回 -1 */
export function cellAt(m: ParsedMap, px: number, py: number): number {
  const c = Math.floor(px / m.tile), r = Math.floor(py / m.tile);
  return c < 0 || r < 0 || c >= m.cols || r >= m.rows ? -1 : r * m.cols + c;
}
export const isBlocked = (m: ParsedMap, px: number, py: number) => { const i = cellAt(m, px, py); return i < 0 || m.blocked[i] === 1; };
export const cellCenter = (m: ParsedMap, i: number) => ({ x: (i % m.cols) * m.tile + m.tile / 2, y: Math.floor(i / m.cols) * m.tile + m.tile / 2 });

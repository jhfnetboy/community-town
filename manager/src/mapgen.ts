// 地图生成：把模板目录整个复制到输出目录，只改写 town.tmj。
import { cp, readFile, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";

export const DOOR_SLOTS = [1, 2, 3, 4] as const;

export interface DoorLink {
  /** 对方镇名 */
  targetName: string;
  /** 对方 Pages 主机名 */
  targetPagesHost: string;
  /** 对方那一侧的门位 */
  targetSlot: number;
}

export interface TownMapInput {
  name: string;
  welcome: string;
  notice: string;
  learningUrl: string;
  /** 门位 -> 已连通的门；没有的门位即关闭 */
  doors: Partial<Record<number, DoorLink>>;
}

interface TiledProperty {
  name: string;
  type?: string;
  value: unknown;
}
interface TiledObject {
  width?: number;
  text?: { text?: unknown; pixelsize?: unknown };
}
interface TiledLayer {
  name?: string;
  visible?: boolean;
  data?: unknown;
  properties?: TiledProperty[];
  layers?: TiledLayer[];
  objects?: TiledObject[];
}

/** 文字缩小的下限（px）：再小就看不清了。 */
const MIN_PIXELSIZE = 10;

/**
 * 估算一行文字的宽度，单位是「字号的倍数」：汉字等全角字符算 1，半角字符算 0.6。
 * 镇名的长度上限（见 service.ts）和招牌文字的缩放都用它。
 */
export function textUnits(text: string): number {
  let units = 0;
  for (const ch of text) units += (ch.codePointAt(0) ?? 0) >= 0x1100 ? 1 : 0.6;
  return units;
}

/** 一个小镇的访问地址。 */
export function townUrl(playBaseUrl: string, pagesHost: string): string {
  return `${playBaseUrl}/_/global/${pagesHost}/town.tmj`;
}

/**
 * 门的目标地址。exitUrl 的写法只在这一处决定。
 * 用以 / 开头的站内绝对路径、不带 play 域名（已实测可行）：玩家留在当前 play 服务器上，
 * 所以换 play 域名时不用重新生成地图。
 */
export function doorTargetUrl(link: Pick<DoorLink, "targetPagesHost" | "targetSlot">): string {
  return `/_/global/${link.targetPagesHost}/town.tmj#entry-${link.targetSlot}`;
}

function doorLabel(link: DoorLink): string {
  return `去 ${link.targetName}`;
}

function findLayer(layers: TiledLayer[], name: string): TiledLayer | undefined {
  for (const layer of layers) {
    if (layer.name === name) return layer;
    if (layer.layers) {
      const found = findLayer(layer.layers, name);
      if (found) return found;
    }
  }
  return undefined;
}

function requireLayer(layers: TiledLayer[], name: string): TiledLayer {
  const layer = findLayer(layers, name);
  if (!layer) throw new Error(`模板缺少图层 ${name}`);
  return layer;
}

/** 让一个外观层彻底不起作用：隐藏并清空瓦片（WorkAdventure 里隐藏图层的碰撞仍然生效，只切 visible 不够）。 */
function disableLayer(layer: TiledLayer): void {
  if (!Array.isArray(layer.data)) throw new Error(`模板图层 ${layer.name} 的瓦片数据必须是未压缩的 CSV 数组`);
  layer.data = layer.data.map(() => 0);
  layer.visible = false;
}

/**
 * 开/关一个门位。「门开着和关着分别长什么样」只在这一处决定。
 * 用的是模板说明推荐的、不依赖地图脚本的做法：启用的外观层设为可见，另一层清空瓦片。
 */
export function applyDoorSlot(layers: TiledLayer[], slot: number, link: DoorLink | undefined): void {
  const door = requireLayer(layers, `door-${slot}`);
  requireLayer(layers, `entry-${slot}`);
  const open = requireLayer(layers, `door-${slot}-open`);
  const closed = requireLayer(layers, `door-${slot}-closed`);

  const others = (door.properties ?? []).filter((p) => p.name !== "exitUrl");
  if (link) {
    door.properties = [...others, { name: "exitUrl", type: "string", value: doorTargetUrl(link) }];
  } else if (others.length > 0) {
    door.properties = others;
  } else {
    delete door.properties;
  }
  const [enabled, disabled] = link ? [open, closed] : [closed, open];
  enabled.visible = true;
  disableLayer(disabled);
}

/** 替换一个字符串里的 {{占位符}}（只扫一遍，替换进去的内容不会被再次展开）。 */
function fill(text: string, vars: Map<string, string>): string {
  return text.replace(/\{\{(\w+)\}\}/g, (whole, key: string) => vars.get(key) ?? whole);
}

/**
 * 招牌、门牌这类文字对象不会自动缩放，填进去的字太长会换行溢出牌面。
 * 对文字里带占位符的对象：按填好后的宽度把 pixelsize 调小到一行放得下（不放大，不小于 MIN_PIXELSIZE）。
 */
function fitPlaceholderTexts(layers: TiledLayer[], vars: Map<string, string>): void {
  for (const layer of layers) {
    if (layer.layers) fitPlaceholderTexts(layer.layers, vars);
    for (const object of layer.objects ?? []) {
      const text = object.text;
      if (!text || typeof text.text !== "string" || !text.text.includes("{{")) continue;
      if (typeof text.pixelsize !== "number" || typeof object.width !== "number") continue;
      const units = textUnits(fill(text.text, vars));
      if (units === 0) continue;
      text.pixelsize = Math.max(MIN_PIXELSIZE, Math.min(text.pixelsize, Math.floor(object.width / units)));
    }
  }
}

/** 遍历 JSON，替换所有字符串值里的占位符。 */
function replacePlaceholders(node: unknown, vars: Map<string, string>): unknown {
  if (typeof node === "string") return fill(node, vars);
  if (Array.isArray(node)) return node.map((item) => replacePlaceholders(item, vars));
  if (node !== null && typeof node === "object") {
    return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, replacePlaceholders(v, vars)]));
  }
  return node;
}

export function renderTownMap(templateJson: string, input: TownMapInput): string {
  const vars = new Map<string, string>([
    ["town_name", input.name],
    ["welcome", input.welcome],
    ["notice", input.notice],
    ["learning_url", input.learningUrl],
  ]);
  for (const slot of DOOR_SLOTS) {
    const link = input.doors[slot];
    vars.set(`door_${slot}_label`, link ? doorLabel(link) : "");
    vars.set(`door_${slot}_url`, link ? doorTargetUrl(link) : "");
  }

  const template = JSON.parse(templateJson) as { layers?: TiledLayer[] };
  if (!Array.isArray(template.layers)) throw new Error("模板的 town.tmj 没有 layers");
  fitPlaceholderTexts(template.layers, vars);
  const map = replacePlaceholders(template, vars) as { layers: TiledLayer[] };
  for (const slot of DOOR_SLOTS) applyDoorSlot(map.layers, slot, input.doors[slot]);
  return JSON.stringify(map);
}

/** 生成一个小镇的静态目录。 */
export async function generateTown(templateDir: string, outDir: string, input: TownMapInput): Promise<void> {
  const templateJson = await readFile(join(templateDir, "town.tmj"), "utf8");
  const rendered = renderTownMap(templateJson, input);
  // 模板里的制作源文件、说明和预览图不发布；ASSETS.md 和素材许可证要随图块一起发布。
  await cp(templateDir, outDir, {
    recursive: true,
    filter: (src) => {
      const rel = relative(templateDir, src);
      return !(rel === '_src' || rel.startsWith('_src' + sep) || rel === 'TEMPLATE.md' || /^preview[^/\\]*\.png$/.test(rel));
    },
  });
  await writeFile(join(outDir, "town.tmj"), rendered);
  // WorkAdventure 从 play 域名跨域加载地图，实测必须有 Access-Control-Allow-Origin: *。
  // Pages 文档说默认就带，这里仍显式写一份，不依赖平台默认值。
  await writeFile(join(outDir, "_headers"), "/*\n  Access-Control-Allow-Origin: *\n");
}

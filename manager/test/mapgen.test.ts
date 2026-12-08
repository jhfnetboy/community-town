import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { doorTargetUrl, generateTown, renderTownMap, townUrl } from "../src/mapgen.js";
import { TEMPLATES_DIR, doorLook, layer, prop, tiles, type TownMap } from "./helpers.js";

const template = readFileSync(join(TEMPLATES_DIR, "mini", "town.tmj"), "utf8");
const base = { name: "镇", welcome: "", notice: "", learningUrl: "https://x.example.test", doors: {} };

describe("mapgen", () => {
  it("地址格式", () => {
    expect(townUrl("https://hub.test", "a.pages.dev")).toBe("https://hub.test/_/global/a.pages.dev/town.tmj");
    // 门：站内绝对路径，不带 play 域名
    expect(doorTargetUrl({ targetPagesHost: "a.pages.dev", targetSlot: 3 })).toBe("/_/global/a.pages.dev/town.tmj#entry-3");
  });

  it("模板本身：四个门位的 exitUrl 都是占位符", () => {
    const map = JSON.parse(template) as TownMap;
    for (const n of [1, 2, 3, 4]) expect(prop(layer(map, `door-${n}`), "exitUrl")).toBe(`{{door_${n}_url}}`);
  });

  it("每个门位独立开关，其余图层不受影响", () => {
    const link = { targetName: "对面", targetPagesHost: "b.pages.dev", targetSlot: 2 };
    const map = JSON.parse(renderTownMap(template, { ...base, doors: { 1: link, 4: { ...link, targetSlot: 1 } } })) as TownMap;
    expect(prop(layer(map, "door-1"), "exitUrl")).toBe("/_/global/b.pages.dev/town.tmj#entry-2");
    expect(prop(layer(map, "door-4"), "exitUrl")).toBe("/_/global/b.pages.dev/town.tmj#entry-1");
    expect([1, 2, 3, 4].map((n) => doorLook(map, n))).toEqual(["open", "closed", "closed", "open"]);
    // 隐藏图层在 WorkAdventure 里仍有碰撞，所以不启用的那层必须连瓦片都没有；启用的那层瓦片原样保留
    const original = JSON.parse(template) as TownMap;
    expect(tiles(map, "door-1-closed")).toBe(0);
    expect(tiles(map, "door-2-open")).toBe(0);
    expect(layer(map, "door-1-open").data).toEqual(layer(original, "door-1-open").data);
    expect(layer(map, "door-2-closed").data).toEqual(layer(original, "door-2-closed").data);
    expect(layer(map, "door-1-closed").data).toHaveLength(layer(original, "door-1-closed").data!.length);
    expect(layer(map, "door-2").properties).toBeUndefined();
    expect(prop(layer(map, "start"), "startLayer")).toBe(true);
    expect([1, 2, 3, 4].map((n) => prop(layer(map, `entry-${n}`), "startLayer"))).toEqual([true, true, true, true]);
    expect(layer(map, "floor").visible).toBe(true);
  });

  it("模板缺门位图层时报错，而不是生成半截地图", () => {
    const broken = JSON.parse(template) as TownMap;
    broken.layers = broken.layers.filter((l) => l.name !== "door-2-closed");
    expect(() => renderTownMap(JSON.stringify(broken), base)).toThrow("模板缺少图层 door-2-closed");
  });

  it("generateTown 复制整个目录，只改写 town.tmj，并写出 _headers", async () => {
    const out = join(mkdtempSync(join(tmpdir(), "town-gen-")), "site");
    await generateTown(join(TEMPLATES_DIR, "mini"), out, base);
    expect(readdirSync(out).sort()).toEqual(["_headers", "tiles.png", "town.tmj"]);
    expect(readFileSync(join(out, "tiles.png")).equals(readFileSync(join(TEMPLATES_DIR, "mini", "tiles.png")))).toBe(true);
    expect(readFileSync(join(out, "_headers"), "utf8")).toContain("Access-Control-Allow-Origin: *");
    expect(readFileSync(join(TEMPLATES_DIR, "mini", "town.tmj"), "utf8")).toBe(template); // 模板没被动
  });
});

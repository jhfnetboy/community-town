// 用仓库里真实的小岛模板（templates/island）生成一张地图，核对模板契约。
import { mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { generateTown } from "../src/mapgen.js";
import { doorLook, layer, prop, tiles, type TownMap } from "./helpers.js";

const ISLAND = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "templates", "island");

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => statSync(join(dir, f)).isFile())
    .sort();
}

describe("真实的小岛模板", () => {
  it("门 1 开通、其余关闭", async () => {
    const out = join(mkdtempSync(join(tmpdir(), "town-island-")), "site");
    await generateTown(ISLAND, out, {
      name: "山茶花读书会小镇",
      welcome: '欢迎来到"山茶花"\n第二行',
      notice: "周六读书会",
      learningUrl: "https://example.com/learn",
      doors: { 1: { targetName: "银杏镇", targetPagesHost: "ginkgo-town.pages.dev", targetSlot: 3 } },
    });

    const text = readFileSync(join(out, "town.tmj"), "utf8");
    expect(text).not.toContain("{{");
    const map = JSON.parse(text) as TownMap;
    const original = JSON.parse(readFileSync(join(ISLAND, "town.tmj"), "utf8")) as TownMap;

    // 门 1：开
    expect(prop(layer(map, "door-1"), "exitUrl")).toBe("/_/global/ginkgo-town.pages.dev/town.tmj#entry-3");
    expect(tiles(map, "door-1-closed")).toBe(0);
    expect(layer(map, "door-1-open").visible).toBe(true);
    expect(layer(map, "door-1-open").data).toEqual(layer(original, "door-1-open").data);
    expect(doorLook(map, 1)).toBe("open");
    // 门 2..4：关
    for (const n of [2, 3, 4]) {
      expect(tiles(map, `door-${n}-open`)).toBe(0);
      expect(prop(layer(map, `door-${n}`), "exitUrl")).toBeUndefined();
      expect(layer(map, `door-${n}-closed`).data).toEqual(layer(original, `door-${n}-closed`).data);
      expect(doorLook(map, n)).toBe("closed");
    }
    // 出口格和入口格本身没被动
    for (const n of [1, 2, 3, 4]) {
      expect(layer(map, `door-${n}`).data).toEqual(layer(original, `door-${n}`).data);
      expect(layer(map, `entry-${n}`).data).toEqual(layer(original, `entry-${n}`).data);
      expect(prop(layer(map, `entry-${n}`), "startLayer")).toBe(true);
    }

    // 填进去的内容
    expect(map.properties.find((p) => p.name === "mapName")?.value).toBe("山茶花读书会小镇");
    const objects = layer(map, "floorLayer").objects as unknown as {
      name: string;
      width: number;
      text?: { text: string; pixelsize: number };
      properties?: { name: string; value: unknown }[];
    }[];
    const texts = objects.filter((o) => o.text).map((o) => o.text!);
    expect(texts.map((t) => t.text)).toEqual(["山茶花读书会小镇", "去 银杏镇", "", "", ""]);
    // 8 个汉字的镇名在 116px 的招牌上要从 20px 缩到 14px；门牌不用缩
    expect(texts.map((t) => t.pixelsize)).toEqual([14, 12, 12, 12, 12]);
    const area = (name: string, key: string) => objects.find((o) => o.name === name)?.properties?.find((p) => p.name === key)?.value;
    expect(area("welcome", "welcomeText")).toBe('欢迎来到"山茶花"\n第二行');
    expect(area("notice", "noticeText")).toBe("周六读书会");
    expect(area("learning", "openWebsite")).toBe("https://example.com/learn");

    // 其余文件原样复制，外加 _headers
    // 制作源文件、说明和预览图不发布
    const expected = filesUnder(ISLAND).filter((f) => !f.startsWith("_src") && f !== "TEMPLATE.md" && !/^preview.*\.png$/.test(f));
    expect(expected).toContain("script.js");
    expect(expected).toContain(join("tiles", "island.png"));
    expect(filesUnder(out)).toEqual([...expected, "_headers"].sort());
    for (const file of expected.filter((f) => f !== "town.tmj")) {
      expect(readFileSync(join(out, file)).equals(readFileSync(join(ISLAND, file))), relative(ISLAND, join(ISLAND, file))).toBe(true);
    }
    expect(readFileSync(join(out, "_headers"), "utf8")).toBe("/*\n  Access-Control-Allow-Origin: *\n");
  });
});

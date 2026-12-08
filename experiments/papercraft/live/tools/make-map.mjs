// Builds dist/island.tmj (40 x 30 cells, 32 px) and dist/tiles.png from the island's LAYOUT.json:
// walkable '1' -> plain sand tile, '0' -> sea tile in "collisions" (collides). Start = the plaza centre.
// The tiles are never seen: the Three.js overlay covers the whole map.
import fs from "node:fs";
import zlib from "node:zlib";
const DIST = new URL("../dist/", import.meta.url).pathname;
const LAYOUT = JSON.parse(fs.readFileSync(DIST + "island/LAYOUT.json", "utf8"));
const W = LAYOUT.area.cols, H = LAYOUT.area.rows, rows = LAYOUT.walkable.rows;

// ---- a 64 x 32 PNG: tile 1 sand, tile 2 sea ----
function png(w, h, px) {
    const crc = (b) => { let c, t = []; for (let n = 0; n < 256; n++) { c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } let r = 0xffffffff; for (const x of b) r = t[(r ^ x) & 255] ^ (r >>> 8); return (r ^ 0xffffffff) >>> 0; };
    const chunk = (type, data) => { const l = Buffer.alloc(4); l.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
    const raw = Buffer.alloc((w * 3 + 1) * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const [r, g, b] = px(x, y); raw.set([r, g, b], y * (w * 3 + 1) + 1 + x * 3); }
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
fs.writeFileSync(DIST + "tiles.png", png(64, 32, (x) => (x < 32 ? [232, 217, 176] : [127, 182, 196])));

const cell = (c, r) => rows[r][c] === "1";
const floor = [], coll = [], start = [];
const START = { col: 20, row: 16 }; // plaza centre (plaza cells col 16..23, row 13..18)
if (!cell(START.col, START.row)) throw new Error("start not walkable");
for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
    floor.push(cell(c, r) ? 1 : 2);
    coll.push(cell(c, r) ? 0 : 2);
    start.push(c === START.col && r === START.row ? 1 : 0);
}
let id = 1;
const tl = (name, data, properties) => ({ id: id++, name, type: "tilelayer", width: W, height: H, x: 0, y: 0, opacity: 1, visible: true, data, ...(properties ? { properties } : {}) });
const map = {
    type: "map", version: "1.10", tiledversion: "1.11.2", orientation: "orthogonal", renderorder: "right-down", infinite: false, compressionlevel: -1,
    width: W, height: H, tilewidth: 32, tileheight: 32,
    properties: [
        { name: "mapName", type: "string", value: "晨光小岛 · 纸艺实时层实验" },
        { name: "mapDescription", type: "string", value: "Papercraft island rendered live over WorkAdventure (experiment)." },
        { name: "script", type: "string", value: "script.js" },
    ],
    tilesets: [{ firstgid: 1, name: "plain", image: "tiles.png", imagewidth: 64, imageheight: 32, tilewidth: 32, tileheight: 32, tilecount: 2, columns: 2, margin: 0, spacing: 0,
        tiles: [{ id: 1, properties: [{ name: "collides", type: "bool", value: true }] }] }],
    layers: [
        tl("floor", floor),
        tl("collisions", coll),
        tl("start", start),
        { id: id++, name: "floorLayer", type: "objectgroup", draworder: "topdown", objects: [], opacity: 1, visible: true, x: 0, y: 0 },
    ],
    nextlayerid: id, nextobjectid: 1,
};
fs.writeFileSync(DIST + "island.tmj", JSON.stringify(map));
console.log("island.tmj", W, "x", H, "blocked", coll.filter(Boolean).length, "start", START);

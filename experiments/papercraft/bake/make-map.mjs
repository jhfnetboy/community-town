#!/usr/bin/env node
// make-map.mjs: turn the layers written by bake.mjs into a WorkAdventure map (Tiled JSON, tilesets embedded).
//
//   node make-map.mjs --bake out --grid out/walk.json --out dist [--name paper] [--script track.js]
//
//   --bake <dir>   folder written by bake.mjs (base.png, fg.png, bake.json, and anim.png / anim-fg.png when baked)
//   --grid <json>  where one may walk: { "cols": 40, "rows": 30, "grid": ["..##..S..", ...] }, one string per row,
//                  one character per cell: '#' blocked, 'S' a start cell (walkable), anything else walkable.
//                  bake.mjs writes one from the scene's own walk field; a hand-made or generated layout works the same.
//   --out <dir>    output folder (default dist): <name>.tmj plus the images it refers to
//   --name <name>  map file name without extension (default paper)
//   --script <js>  a WorkAdventure map script to ship with the map (copied next to it, set as the map's "script")
//
// Each image is used whole as one tileset: cell (i, j) of the map shows tile j * cols + i of the picture.
// Layers, bottom to top: start, collisions (invisible marker tiles), base, anim, floorLayer (where WorkAdventure draws
// the characters), fg (the tall parts again, so a character behind them is covered), anim-fg.
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';

const A = {};
for (let i = 2; i < process.argv.length; i += 2) {
  const k = process.argv[i];
  if (!k.startsWith('--') || process.argv[i + 1] === undefined) { console.error('usage: node make-map.mjs --bake <dir> --grid <json> [--out dist] [--name paper]'); process.exit(2); }
  A[k.slice(2)] = process.argv[i + 1];
}
if (!A.bake || !A.grid) { console.error('usage: node make-map.mjs --bake <dir> --grid <json> [--out dist] [--name paper]'); process.exit(2); }
const bakeDir = path.resolve(A.bake), outDir = path.resolve(A.out ?? 'dist'), name = A.name ?? 'paper';
const meta = JSON.parse(fs.readFileSync(path.join(bakeDir, 'bake.json'), 'utf8'));
const G = JSON.parse(fs.readFileSync(path.resolve(A.grid), 'utf8'));
const { cols, rows, tile } = meta;
if (G.cols !== cols || G.rows !== rows || !Array.isArray(G.grid) || G.grid.length !== rows || G.grid.some((r) => typeof r !== 'string' || r.length !== cols))
  throw new Error(`the grid must be ${cols}x${rows} (the size that was baked): ${rows} strings of ${cols} characters`);
fs.mkdirSync(outDir, { recursive: true });

const N = cols * rows;
const layerOf = (fn) => { const d = new Array(N).fill(0); for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) d[j * cols + i] = fn(i, j) || 0; return d; };
// which cells of an RGBA picture have anything in them (cw x ch cells)
async function inked(file, cw, ch) {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (info.width !== cw * tile || info.height !== ch * tile) throw new Error(`${file} is ${info.width}x${info.height}, expected ${cw * tile}x${ch * tile}`);
  const out = new Uint8Array(cw * ch);
  for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) if (data[(y * info.width + x) * 4 + 3] > 0) out[Math.floor(y / tile) * cw + Math.floor(x / tile)] = 1;
  return out;
}
const copy = (f) => fs.copyFileSync(path.join(bakeDir, f), path.join(outDir, f));
const tilesets = [], layers = [];
let gid = 1, layerId = 1;
const addSet = (o) => { const first = gid; tilesets.push({ columns: o.imagewidth / tile, firstgid: first, margin: 0, spacing: 0, tileheight: tile, tilewidth: tile, tilecount: (o.imagewidth / tile) * (o.imageheight / tile), ...o }); gid += (o.imagewidth / tile) * (o.imageheight / tile); return first; };
const addLayer = (lname, data) => layers.push({ data, height: rows, id: layerId++, name: lname, opacity: 1, type: 'tilelayer', visible: true, width: cols, x: 0, y: 0 });

// 1. marker tiles: fully transparent, tile 0 collides, tile 1 marks the start
await sharp({ create: { width: tile * 2, height: tile, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toFile(path.join(outDir, 'zones.png'));
const zones = addSet({ name: 'paper-zones', image: 'zones.png', imagewidth: tile * 2, imageheight: tile, tiles: [{ id: 0, properties: [{ name: 'collides', type: 'bool', value: true }] }] });
const starts = G.grid.join('').split('').filter((c) => c === 'S').length;
if (!starts) throw new Error("the grid has no 'S' cell: the map needs at least one start cell");
addLayer('start', layerOf((i, j) => (G.grid[j][i] === 'S' ? zones + 1 : 0)));
addLayer('collisions', layerOf((i, j) => (G.grid[j][i] === '#' ? zones : 0)));

// 2. the baked picture
copy('base.png');
const base = addSet({ name: 'paper-base', image: 'base.png', imagewidth: cols * tile, imageheight: rows * tile });
addLayer('base', layerOf((i, j) => base + j * cols + i));

// 3. an animated patch: frames side by side in one strip; the first frame's tiles carry the animation
const an = meta.anim && fs.existsSync(path.join(bakeDir, 'anim.png')) ? meta.anim : null;
const inAnim = (i, j) => an && i >= an.x && i < an.x + an.w && j >= an.y && j < an.y + an.h;
const animTiles = (keep) => {
  const out = [], sc = an.w * an.frames;
  for (let r = 0; r < an.h; r++) for (let c = 0; c < an.w; c++) if (keep(c, r))
    out.push({ id: r * sc + c, animation: Array.from({ length: an.frames }, (_, k) => ({ tileid: r * sc + k * an.w + c, duration: an.frameMs })) });
  return out;
};
if (an) {
  copy('anim.png');
  const first = addSet({ name: 'paper-anim', image: 'anim.png', imagewidth: an.w * an.frames * tile, imageheight: an.h * tile, tiles: animTiles(() => true) });
  addLayer('anim', layerOf((i, j) => (inAnim(i, j) ? first + (j - an.y) * an.w * an.frames + (i - an.x) : 0)));
}

layers.push({ draworder: 'topdown', id: layerId++, name: 'floorLayer', objects: [], opacity: 1, type: 'objectgroup', visible: true, x: 0, y: 0 });

// 4. the tall parts, above the characters (cells with nothing in them stay empty)
copy('fg.png');
const fgInk = await inked(path.join(bakeDir, 'fg.png'), cols, rows);
const fg = addSet({ name: 'paper-fg', image: 'fg.png', imagewidth: cols * tile, imageheight: rows * tile });
addLayer('fg', layerOf((i, j) => (fgInk[j * cols + i] && !inAnim(i, j) ? fg + j * cols + i : 0)));
let fgAnimCells = 0;
if (an && fs.existsSync(path.join(bakeDir, 'anim-fg.png'))) {
  copy('anim-fg.png');
  const ink = await inked(path.join(bakeDir, 'anim-fg.png'), an.w * an.frames, an.h);
  const any = (c, r) => { for (let k = 0; k < an.frames; k++) if (ink[r * an.w * an.frames + k * an.w + c]) return true; return false; };
  const first = addSet({ name: 'paper-anim-fg', image: 'anim-fg.png', imagewidth: an.w * an.frames * tile, imageheight: an.h * tile, tiles: animTiles(any) });
  addLayer('anim-fg', layerOf((i, j) => { if (!inAnim(i, j) || !any(i - an.x, j - an.y)) return 0; fgAnimCells++; return first + (j - an.y) * an.w * an.frames + (i - an.x); }));
}

const map = {
  compressionlevel: -1, height: rows, width: cols, infinite: false, orientation: 'orthogonal', renderorder: 'right-down',
  tiledversion: '1.11.2', version: '1.10', type: 'map', tileheight: tile, tilewidth: tile, nextlayerid: layerId, nextobjectid: 1,
  properties: [
    { name: 'mapName', type: 'string', value: 'Paper bake (experiment)' },
    { name: 'mapDescription', type: 'string', value: 'A Three.js papercraft scene baked to a flat picture.' },
    { name: 'mapCopyright', type: 'string', value: 'Scene rendered with Papercraft (github.com/xikhar/papercraft, MIT).' },
  ],
  layers, tilesets,
};
if (A.script) {
  fs.copyFileSync(path.resolve(A.script), path.join(outDir, path.basename(A.script)));
  map.properties.push({ name: 'script', type: 'string', value: path.basename(A.script) });
}
const file = path.join(outDir, `${name}.tmj`);
fs.writeFileSync(file, JSON.stringify(map));
const sizes = Object.fromEntries(fs.readdirSync(outDir).map((f) => [f, fs.statSync(path.join(outDir, f)).size]));
console.log(JSON.stringify({ map: file, cols, rows, blocked: G.grid.join('').split('').filter((c) => c === '#').length, starts,
  fgCells: fgInk.reduce((s, v) => s + v, 0), animCells: an ? an.w * an.h : 0, fgAnimCells, tiles: gid - 1, bytes: sizes, totalBytes: Object.values(sizes).reduce((s, v) => s + v, 0) }, null, 1));

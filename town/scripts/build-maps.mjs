#!/usr/bin/env node
// 把三张内置小镇收进 town/dist/public/maps/<slug>/town.tmj（构建产物，不进仓库），
// 并写 town/dist/public/maps/builtin.json。
// 跑法：cd town && node scripts/build-maps.mjs
// 小城镇的菜地来自 experiments/littlecity/out/plots.json，要先跑 experiments/littlecity/build.sh
// （vite 默认 5179，可用 URL 改）。小城镇还会带上 dist/live.json，并写地图属性 liveView。
// 脚本会自己带上 --experimental-strip-types，以便调用 shared 里的 parseTmj / resolveExit。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { register } from 'node:module';
import { deflateSync } from 'node:zlib';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..'); // community-town
const town = path.resolve(here, '..');

if (!process.execArgv.includes('--experimental-strip-types')) {
  const r = spawnSync(process.execPath, ['--experimental-strip-types', ...process.argv.slice(1)], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}

const loader = `
export async function resolve(specifier, context, nextResolve) {
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\\.(ts|js|mjs|cjs|json|node)$/.test(specifier)) {
    try { return await nextResolve(specifier + '.ts', context); } catch { /* 交给原来的解析 */ }
  }
  return nextResolve(specifier, context);
}
`;
register('data:text/javascript,' + encodeURIComponent(loader));
const { parseTmj } = await import(pathToFileURL(path.join(town, 'shared/tmj.ts')).href);
const { resolveExit } = await import(pathToFileURL(path.join(town, 'shared/exits.ts')).href);

const SLUGS = ['little-town', 'pixel-island', 'paper-island'];

/** 三镇的门：层名 → 新的 exitUrl。入口层沿用原图（startLayer=true，层名即入口名）。 */
const TOWNS = [
  {
    slug: 'little-town',
    name: '小城镇',
    specialty: 'tulip',
    src: path.join(root, 'experiments/littlecity/dist/little-town.tmj'),
    plots: 'garden',
    // 建房地的 kind 已经写在 plots.json 里（plot-17..plot-24），这里不再改。
    exits: { 'door-1': '/t/pixel-island#entry-1' },
  },
  {
    slug: 'pixel-island',
    name: '像素岛',
    specialty: 'carrot',
    src: path.join(root, 'maps/dist/island-demo.tmj'),
    plots: 'clearing',
    lotTail: 2, // 6 块里编号最大的 2 块是建房地
    // 南码头回小城镇，东码头去纸艺岛。door-3 / door-4 原来是空地址，不当作门。
    exits: {
      'door-1': '/t/little-town#entry-1',
      'door-2': '/t/paper-island#from-island-demo',
    },
  },
  {
    slug: 'paper-island',
    name: '纸艺岛',
    specialty: 'sunflower',
    src: path.join(root, 'experiments/papercraft/island-bake/dist/paper-island.tmj'),
    plots: 'clearing',
    lotTail: 2,
    exits: { 'to-island-demo': '/t/pixel-island#entry-2' },
  },
];

const outRoot = path.join(town, 'dist/public/maps');
fs.rmSync(outRoot, { recursive: true, force: true });
fs.mkdirSync(outRoot, { recursive: true });

const propsOf = (p) => Object.fromEntries((p ?? []).map((x) => [x.name, x.value]));
const flat = (layers) => {
  const o = [];
  for (const l of layers ?? []) {
    if (l.type === 'group') o.push(...flat(l.layers));
    else o.push(l);
  }
  return o;
};

/** 1×1 全透明 PNG（图块集引用它，出口层用这个看不见的图块）。 */
function transparentPng(size) {
  const raw = Buffer.alloc(size * size * 4);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const chunk = (type, data) => {
    const t = Buffer.from(type);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = crc32(Buffer.concat([t, data]));
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc >>> 0);
    return Buffer.concat([len, t, data, c]);
  };
  const scan = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) scan.set(raw.subarray(y * size * 4, (y + 1) * size * 4), y * (size * 4 + 1) + 1);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(scan)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
function crc32(buf) {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c;
}

function walkLayers(layers, fn) {
  for (const l of layers ?? []) {
    fn(l);
    if (l.type === 'group') walkLayers(l.layers, fn);
  }
}

/** 图块集 image 的相对路径原样拷到目标目录，不跟 script、track.js、live/。 */
function copyImages(map, srcDir, destDir) {
  const seen = new Set();
  for (const ts of map.tilesets ?? []) {
    const img = ts.image;
    if (typeof img !== 'string' || !img || img.startsWith('data:')) continue;
    if (seen.has(img)) continue;
    seen.add(img);
    if (img.split(/[\\/]/).includes('live') || img.endsWith('.js')) continue;
    const from = path.resolve(srcDir, img);
    const to = path.resolve(destDir, img);
    if (!from.startsWith(srcDir + path.sep) && from !== srcDir) throw new Error(`图块路径跑出地图目录：${img}`);
    if (!fs.existsSync(from)) throw new Error(`缺图：${from}`);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
  }
}

function rewriteExits(map, destDir, exits, exitCells) {
  const seen = new Set();
  walkLayers(map.layers, (l) => {
    if (!l.properties) return;
    l.properties = l.properties.filter((p) => {
      if (p.name !== 'exitUrl') return true;
      const next = exits[l.name];
      if (next) {
        p.type = 'string';
        p.value = next;
        seen.add(l.name);
        return true;
      }
      // 空地址或指向本运行时不认识的旧地图：去掉，不当作门。
      return false;
    });
  });
  for (const [name, url] of Object.entries(exits)) {
    if (seen.has(name)) continue;
    const cells = exitCells?.[name];
    if (!cells?.length) throw new Error(`地图缺少出口层 ${name}，也没有备用格子`);
    addExitLayer(map, destDir, name, url, cells);
  }
}

/** 某张图没有需要的门时才用：加一层透明出口格。这里三张图的门都在，留着备用。 */
function addExitLayer(map, destDir, name, url, cells) {
  const tile = map.tilewidth;
  const file = 'zones-exit.png';
  if (!fs.existsSync(path.join(destDir, file))) fs.writeFileSync(path.join(destDir, file), transparentPng(tile));
  let maxGid = 1;
  for (const ts of map.tilesets) {
    const n = (ts.tilecount ?? ((ts.imagewidth / ts.tilewidth) * (ts.imageheight / ts.tileheight))) || 1;
    maxGid = Math.max(maxGid, ts.firstgid + n);
  }
  map.tilesets.push({
    columns: 1, firstgid: maxGid, margin: 0, spacing: 0,
    tileheight: tile, tilewidth: tile, tilecount: 1, name: 'exit-marker',
    image: file, imagewidth: tile, imageheight: tile,
  });
  const data = new Array(map.width * map.height).fill(0);
  for (const [i, j] of cells) data[j * map.width + i] = maxGid;
  let maxId = 0;
  walkLayers(map.layers, (l) => { if (l.id > maxId) maxId = l.id; });
  map.layers.push({
    data, height: map.height, id: maxId + 1, name, opacity: 1, type: 'tilelayer', visible: true, width: map.width, x: 0, y: 0,
    properties: [{ name: 'exitUrl', type: 'string', value: url }],
  });
  map.nextlayerid = Math.max(map.nextlayerid ?? 1, maxId + 2);
}

function addPlots(map, plots) {
  const tile = map.tilewidth;
  let maxId = 0, maxObj = 0;
  walkLayers(map.layers, (l) => {
    if (l.id > maxId) maxId = l.id;
    for (const o of l.objects ?? []) if (o.id > maxObj) maxObj = o.id;
  });
  // 换掉同名旧层，避免地块叠两遍。
  map.layers = map.layers.filter((l) => l.name !== 'plots');
  const objects = plots.map((p) => ({
    id: ++maxObj,
    name: p.name,
    type: '',
    x: p.col * tile,
    y: p.row * tile,
    width: p.w * tile,
    height: p.h * tile,
    rotation: 0,
    visible: true,
    properties: [{ name: 'kind', type: 'string', value: p.kind }],
  }));
  const floorAt = map.layers.findIndex((l) => l.name === 'floorLayer');
  const layer = {
    draworder: 'topdown', id: maxId + 1, name: 'plots', objects, opacity: 1,
    type: 'objectgroup', visible: true, x: 0, y: 0,
  };
  if (floorAt >= 0) map.layers.splice(floorAt + 1, 0, layer);
  else map.layers.push(layer);
  map.nextlayerid = Math.max(map.nextlayerid ?? 1, maxId + 2);
  map.nextobjectid = maxObj + 1;
}

/** 出生点附近、互相不重叠的 2×2 可走空地。出口格和入口格不占。 */
function clearingPlots(parsed, count) {
  const cols = parsed.cols;
  const spawn = parsed.entries.get('start') ?? [...parsed.entries.values()][0] ?? [];
  let sx = cols / 2, sy = parsed.rows / 2;
  if (spawn.length) {
    sx = spawn.reduce((s, i) => s + (i % cols), 0) / spawn.length;
    sy = spawn.reduce((s, i) => s + Math.floor(i / cols), 0) / spawn.length;
  }
  const banned = new Set(parsed.exits.keys());
  for (const cells of parsed.entries.values()) for (const c of cells) banned.add(c);
  const cands = [];
  for (let r = 0; r < parsed.rows - 1; r++) for (let c = 0; c < cols - 1; c++) {
    const idx = [r * cols + c, r * cols + c + 1, (r + 1) * cols + c, (r + 1) * cols + c + 1];
    if (idx.some((i) => parsed.blocked[i] === 1 || banned.has(i))) continue;
    cands.push({ c, r, d: Math.hypot(c + 0.5 - sx, r + 0.5 - sy) });
  }
  cands.sort((a, b) => a.d - b.d || a.r - b.r || a.c - b.c);
  const taken = new Set();
  const out = [];
  for (const k of cands) {
    const idx = [k.r * cols + k.c, k.r * cols + k.c + 1, (k.r + 1) * cols + k.c, (k.r + 1) * cols + k.c + 1];
    if (idx.some((i) => taken.has(i))) continue;
    for (const i of idx) taken.add(i);
    out.push({ name: `plot-${out.length + 1}`, kind: 'garden', col: k.c, row: k.r, w: 2, h: 2 });
    if (out.length === count) break;
  }
  if (out.length < count) throw new Error(`可走空地不够 ${count} 块 2×2，只找到 ${out.length}`);
  return out;
}

function gardenPlots() {
  const file = path.join(root, 'experiments/littlecity/out/plots.json');
  if (!fs.existsSync(file)) throw new Error(`没有 ${file}。先跑 experiments/littlecity/build.sh（vite 在 5179）`);
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  const plots = j.plots ?? [];
  if (!plots.length) throw new Error('plots.json 里没有地块');
  if (plots.length > 24) throw new Error(`地块超过 24 块：${plots.length}`);
  const seen = new Set();
  return plots.map((p) => {
    if (typeof p.name !== 'string' || !/^plot-\d+$/.test(p.name)) throw new Error(`地块名不对：${p.name}`);
    if (seen.has(p.name)) throw new Error(`地块名重复：${p.name}`);
    seen.add(p.name);
    if (p.kind !== 'garden' && p.kind !== 'lot') throw new Error(`地块 ${p.name} 种类不对：${p.kind}`);
    if (!(p.w >= 1 && p.h >= 1)) throw new Error(`地块 ${p.name} 尺寸不对`);
    return { name: p.name, kind: p.kind, col: p.col, row: p.row, w: p.w, h: p.h };
  });
}

function cellsOfLayer(map, layer) {
  const data = layer.data;
  const out = [];
  if (!Array.isArray(data)) return out;
  for (let i = 0; i < data.length; i++) if ((data[i] & 0x1fffffff) !== 0) out.push([i % map.width, Math.floor(i / map.width)]);
  return out;
}

const built = [];
for (const t of TOWNS) {
  const map = JSON.parse(fs.readFileSync(t.src, 'utf8'));
  const srcDir = path.dirname(t.src);
  const dest = path.join(outRoot, t.slug);
  fs.mkdirSync(dest, { recursive: true });
  map.properties = (map.properties ?? []).filter((p) => p.name !== 'script' && p.name !== 'liveView');
  if (t.slug === 'little-town') {
    const liveSrc = path.join(srcDir, 'live.json');
    if (!fs.existsSync(liveSrc)) throw new Error(`没有 ${liveSrc}。先跑 experiments/littlecity/build.sh`);
    const live = JSON.parse(fs.readFileSync(liveSrc, 'utf8'));
    if (live.version !== 1 || live.cols !== map.width || live.rows !== map.height || !Array.isArray(live.cells) || live.cells.length !== live.cols * live.rows) {
      throw new Error(`live.json 和 ${t.slug} 的地图对不上`);
    }
    fs.copyFileSync(liveSrc, path.join(dest, 'live.json'));
    const buildSrc = path.join(root, 'experiments/littlecity/out/build.json');
    if (!fs.existsSync(buildSrc)) throw new Error(`没有 ${buildSrc}。先跑 experiments/littlecity/build.sh`);
    const spec = JSON.parse(fs.readFileSync(buildSrc, 'utf8'));
    const lotIds = Object.keys(spec.lots ?? {});
    if (spec.version !== 1 || lotIds.length !== 8) throw new Error(`build.json 应有 8 块建房地，实际 ${lotIds.length}`);
    fs.copyFileSync(buildSrc, path.join(dest, 'build.json'));
    map.properties.push({ name: 'liveView', type: 'string', value: '/maps/little-town/live.json' });
  }
  copyImages(map, srcDir, dest);
  // 补出来的透明图块写在目标目录，不要再按来源目录去拷。
  rewriteExits(map, dest, t.exits, t.exitCells);
  const before = parseTmj(map);
  const plots = t.plots === 'garden' ? gardenPlots() : clearingPlots(before, 6);
  // 编号最大的几块改成建房地，位置和名字不动。
  // 没写 lotTail 时不改：slice(-undefined) 等于 slice(0)，会把整镇的地都变成建房地。
  if (t.lotTail > 0) for (const p of plots.slice(-t.lotTail)) p.kind = 'lot';
  // 地块必须整块可走，并且不压在出口上（踩上去会直接出镇）。
  for (const p of plots) {
    for (let j = p.row; j < p.row + p.h; j++) for (let i = p.col; i < p.col + p.w; i++) {
      if (i < 0 || j < 0 || i >= before.cols || j >= before.rows) throw new Error(`${t.slug} ${p.name} 越界 ${i},${j}`);
      const idx = j * before.cols + i;
      if (before.blocked[idx] === 1) throw new Error(`${t.slug} ${p.name} 格 ${i},${j} 不能走`);
      if (before.exits.has(idx)) throw new Error(`${t.slug} ${p.name} 压在出口 ${i},${j}`);
    }
  }
  addPlots(map, plots);
  // 入口格和出口格不能是同一格。
  const entryCells = new Set();
  for (const l of flat(map.layers)) {
    const pr = propsOf(l.properties);
    if (l.type === 'tilelayer' && (l.name === 'start' || pr.startLayer === true)) for (const [i, j] of cellsOfLayer(map, l)) entryCells.add(`${i},${j}`);
  }
  for (const l of flat(map.layers)) {
    const pr = propsOf(l.properties);
    if (l.type !== 'tilelayer' || typeof pr.exitUrl !== 'string') continue;
    for (const [i, j] of cellsOfLayer(map, l)) if (entryCells.has(`${i},${j}`)) throw new Error(`${t.slug} 出口 ${l.name} 和入口重叠于 ${i},${j}`);
  }
  fs.writeFileSync(path.join(dest, 'town.tmj'), JSON.stringify(map));
  built.push({ t, map, dest });
}

/**
 * 小城镇的建房地（build.json）和地图对得上：8 块 plot-17..24，每块 3×3 列同高；
 * 列登记的 2D 格都在这块地的矩形里、都能走；矩形整块能走、不压菜地、彼此不重叠；
 * 不同地块的列至少隔 1 列，挨得近的颜色不同（同色相邻的房子会并成一栋）。
 */
function checkLots(spec, m) {
  const bad = (msg) => { throw new Error(`build.json：${msg}`); };
  const ids = Array.from({ length: 8 }, (_, i) => `plot-${17 + i}`);
  if (spec.version !== 1) bad('version 不是 1');
  if (Object.keys(spec.lots).sort().join() !== [...ids].sort().join()) bad(`地块应为 ${ids.join(',')}`);
  const lots = m.plots.filter((p) => p.kind === 'lot').map((p) => p.id).sort();
  if (lots.join() !== [...ids].sort().join()) bad(`地图里的建房地是 ${lots.join(',')}`);
  const rectOf = (id) => {
    const p = m.plots.find((x) => x.id === id);
    return { col: p.rect.x / m.tile, row: p.rect.y / m.tile, w: p.rect.w / m.tile, h: p.rect.h / m.tile };
  };
  const overlap = (a, b) => a.col < b.col + b.w && b.col < a.col + a.w && a.row < b.row + b.h && b.row < a.row + a.h;
  const gardens = m.plots.filter((p) => p.kind === 'garden').map((p) => rectOf(p.id));
  const seen = new Set();
  for (const id of ids) {
    const lot = spec.lots[id];
    if (!Number.isInteger(lot.color) || lot.color < 0 || lot.color > 7) bad(`${id} 颜色不对`);
    if (lot.cols.length !== 9 || new Set(lot.cols.map((c) => c[2])).size !== 1) bad(`${id} 不是 9 列同高`);
    const x0 = Math.min(...lot.cols.map((c) => c[0])), z0 = Math.min(...lot.cols.map((c) => c[1]));
    for (let dz = 0; dz < 3; dz++) for (let dx = 0; dx < 3; dx++) {
      if (!lot.cols.some((c) => c[0] === x0 + dx && c[1] === z0 + dz)) bad(`${id} 不是 3×3`);
    }
    const r = rectOf(id), inside = new Set();
    for (let j = r.row; j < r.row + r.h; j++) for (let i = r.col; i < r.col + r.w; i++) {
      const idx = j * m.cols + i;
      if (m.blocked[idx] !== 0) bad(`${id} 矩形里 ${i},${j} 不能走`);
      inside.add(idx);
    }
    for (const [x, z] of lot.cols) {
      const key = `${x},${z}`;
      if (seen.has(key)) bad(`列 ${key} 被两块地占用`);
      seen.add(key);
      const cells = spec.cells[key];
      if (!cells?.length) bad(`列 ${key} 没有 2D 格`);
      for (const idx of cells) if (!inside.has(idx)) bad(`列 ${key} 的格 ${idx} 不在 ${id} 矩形里`);
    }
    for (const g of gardens) if (overlap(r, g)) bad(`${id} 压到了菜地`);
  }
  for (let a = 0; a < ids.length; a++) for (let b = a + 1; b < ids.length; b++) {
    const A = spec.lots[ids[a]], B = spec.lots[ids[b]];
    for (const ca of A.cols) for (const cb of B.cols) {
      if (Math.max(Math.abs(ca[0] - cb[0]), Math.abs(ca[1] - cb[1])) < 2) bad(`${ids[a]} 和 ${ids[b]} 挨着`);
    }
    const ra = rectOf(ids[a]), rb = rectOf(ids[b]);
    if (overlap(ra, rb)) bad(`${ids[a]} 和 ${ids[b]} 的矩形重叠`);
    const near = ra.col <= rb.col + rb.w + 1 && rb.col <= ra.col + ra.w + 1 && ra.row <= rb.row + rb.h + 1 && rb.row <= ra.row + ra.h + 1;
    if (near && A.color === B.color) bad(`${ids[a]} 和 ${ids[b]} 挨得近却同色`);
  }
}

const parsed = new Map();
const report = [];
for (const { t } of built) {
  const map = JSON.parse(fs.readFileSync(path.join(outRoot, t.slug, 'town.tmj'), 'utf8'));
  if ((map.properties ?? []).some((p) => p.name === 'script')) throw new Error(`${t.slug} 仍有 script`);
  const liveProp = (map.properties ?? []).find((p) => p.name === 'liveView');
  if (t.slug === 'little-town') {
    if (!liveProp || liveProp.value !== '/maps/little-town/live.json') throw new Error('little-town 缺少 liveView');
    if (!fs.existsSync(path.join(outRoot, t.slug, 'live.json'))) throw new Error('little-town 缺少 live.json');
  } else if (liveProp) throw new Error(`${t.slug} 不该有 liveView`);
  const m = parseTmj(map);
  parsed.set(t.slug, m);
  if (t.slug === 'little-town') checkLots(JSON.parse(fs.readFileSync(path.join(outRoot, t.slug, 'build.json'), 'utf8')), m);
  const entries = [...m.entries.keys()];
  if (!entries.length) throw new Error(`${t.slug} 没有入口`);
  const exits = [];
  for (const url of new Set(m.exits.values())) {
    const to = resolveExit(url);
    if (!to || !SLUGS.includes(to.slug)) throw new Error(`${t.slug} 出口目标不是三镇之一：${url}`);
    if (!to.entry) throw new Error(`${t.slug} 出口没有入口名：${url}`);
    exits.push(`${to.slug}#${to.entry}`);
  }
  if (!exits.length) throw new Error(`${t.slug} 没有出口`);
  const walk = m.blocked.reduce((s, v) => s + (v === 0 ? 1 : 0), 0);
  const lotN = m.plots.filter((p) => p.kind === 'lot').length;
  report.push({ slug: t.slug, entries, exits, walk, plots: m.plots.length, lots: lotN, cols: m.cols, rows: m.rows });
}
for (const { t } of built) {
  const m = parsed.get(t.slug);
  for (const url of new Set(m.exits.values())) {
    const to = resolveExit(url);
    const dest = parsed.get(to.slug);
    if (!dest.entries.has(to.entry)) throw new Error(`${t.slug} → ${to.slug}#${to.entry}，对方没有这个入口`);
  }
}
// 每对相邻镇都有去和回。
const need = [
  ['little-town', 'pixel-island'],
  ['pixel-island', 'little-town'],
  ['pixel-island', 'paper-island'],
  ['paper-island', 'pixel-island'],
];
for (const [from, to] of need) {
  const urls = [...parsed.get(from).exits.values()];
  if (!urls.some((u) => resolveExit(u)?.slug === to)) throw new Error(`缺门：${from} → ${to}`);
}

const builtin = TOWNS.map((t) => ({ slug: t.slug, name: t.name, specialty: t.specialty, mapUrl: `/maps/${t.slug}/town.tmj` }));
fs.writeFileSync(path.join(outRoot, 'builtin.json'), JSON.stringify(builtin, null, 2) + '\n');

for (const row of report) {
  console.log(`${row.slug}  ${row.cols}×${row.rows}  入口 ${row.entries.join(',')}  出口 ${row.exits.join(',')}  可走 ${row.walk}  地块 ${row.plots}（建房 ${row.lots}）`);
}
console.log('builtin.json', builtin.length);

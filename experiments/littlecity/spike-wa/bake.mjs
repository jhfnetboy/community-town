#!/usr/bin/env node
// 把一个 Little City 小镇烘焙成 make-map.mjs 认的输入：base.png、fg.png、bake.json、walk.json、doors.json、plots.json、build.json。
//   node spike-wa/bake.mjs --url http://127.0.0.1:5179 --out <目录> [--seed 7 | --code <分享码>] [--exit-url <门通往的地址>] [--check <检查图路径>]
// 需要 vite 开着（pnpm exec vite --port 5179）。画面 3072×3072，切成 96×96 个 32px 格子。
// fg.png 用两遍渲染合成：A 是完整小镇，B 是同一地形去掉所有 blocks/edges 的 bare 版；
// 两遍不同的像素就是「立在地上的东西」，其中画在占地格子北缘（画面上方）之上的部分放进 fg.png。
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const A = {};
for (let i = 2; i < process.argv.length; i += 2) A[process.argv[i].slice(2)] = process.argv[i + 1];
const url = A.url ?? 'http://127.0.0.1:5179';
const out = path.resolve(A.out ?? 'out');
const SIZE = 3072, TILE = 32, N = SIZE / TILE;
const GARDEN_LIMIT = 16;
const LOT_COUNT = 8;
fs.mkdirSync(out, { recursive: true });

const rectOf = (c) => {
  const xs = c.quad.map((p) => p[0]), ys = c.quad.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};
const cross2 = (ax, ay, bx, by) => ax * by - ay * bx;
const insideQuad = (px, py, quad) => {
  let sign = 0;
  for (let k = 0; k < 4; k++) {
    const [x1, y1] = quad[k], [x2, y2] = quad[(k + 1) % 4];
    const c = (x2 - x1) * (py - y1) - (y2 - y1) * (px - x1);
    if (c === 0) continue;
    const s = c > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
};
const invBilinear = (px, py, quad) => {
  const [p00, p10, p11, p01] = quad;
  const ex = p10[0] - p00[0], ey = p10[1] - p00[1];
  const fx = p01[0] - p00[0], fy = p01[1] - p00[1];
  const gx = p00[0] - p10[0] - p01[0] + p11[0], gy = p00[1] - p10[1] - p01[1] + p11[1];
  const hx = px - p00[0], hy = py - p00[1];
  const k2 = cross2(gx, gy, ex, ey);
  const k1 = cross2(hx, hy, gx, gy) - cross2(ex, ey, fx, fy);
  const k0 = cross2(hx, hy, fx, fy);
  const rank = (u, v) => (u < 0 ? -u : u > 1 ? u - 1 : 0) + (v < 0 ? -v : v > 1 ? v - 1 : 0);
  const candidates = [];
  const pushU = (u) => {
    if (!Number.isFinite(u)) return;
    const denx = fx + u * gx, deny = fy + u * gy;
    let v;
    if (Math.abs(denx) >= Math.abs(deny)) {
      if (Math.abs(denx) < 1e-14) return;
      v = (hx - u * ex) / denx;
    } else {
      if (Math.abs(deny) < 1e-14) return;
      v = (hy - u * ey) / deny;
    }
    if (Number.isFinite(v)) candidates.push([u, v]);
  };
  if (Math.abs(k2) < 1e-8) {
    if (Math.abs(k1) >= 1e-14) pushU(-k0 / k1);
  } else {
    const disc = k1 * k1 - 4 * k2 * k0;
    if (disc >= 0) {
      const s = Math.sqrt(disc);
      pushU((-k1 + s) / (2 * k2));
      pushU((-k1 - s) / (2 * k2));
    }
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => rank(a[0], a[1]) - rank(b[0], b[1]));
  return candidates[0];
};
const round5 = (n) => Math.round(n * 1e5) / 1e5;
const segHitsRect = (p0, p1, x0, y0, x1, y1) => {
  const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
  for (let t = 0; t <= len; t += 2) {
    const x = p0[0] + (p1[0] - p0[0]) * (t / len), y = p0[1] + (p1[1] - p0[1]) * (t / len);
    if (x >= x0 && x < x1 && y >= y0 && y < y1) return true;
  }
  return false;
};
const rectsOverlap = (a, b) => a.col < b.col + b.w && b.col < a.col + a.w && a.row < b.row + b.h && b.row < a.row + a.h;

/** 碰撞、live 归并、出生点和门。和改文件之前同一套规则。 */
function derive(cols, edges, cellH) {
  const grid = Array.from({ length: N }, () => new Array(N).fill('#'));
  const paint = (x0, y0, x1, y1, v) => {
    for (let j = Math.max(0, Math.floor(y0 / TILE)); j < Math.min(N, Math.ceil(y1 / TILE)); j++)
      for (let i = Math.max(0, Math.floor(x0 / TILE)); i < Math.min(N, Math.ceil(x1 / TILE)); i++) {
        const cx = (i + 0.5) * TILE, cy = (j + 0.5) * TILE;
        if (cx >= x0 && cx < x1 && cy >= y0 && cy < y1) grid[j][i] = v;
      }
  };
  const land = cols.filter((c) => c.h > 0).sort((a, b) => a.z - b.z || a.h - b.h);
  const cellCol = new Array(N * N).fill(null);
  for (const c of land) {
    const [x0, y0, x1, y1] = rectOf(c);
    paint(x0, y0, x1, y1, c.walk ? '.' : '#');
    const j0 = Math.max(0, Math.floor(y0 / TILE)), j1 = Math.min(N, Math.ceil(y1 / TILE));
    const i0 = Math.max(0, Math.floor(x0 / TILE)), i1 = Math.min(N, Math.ceil(x1 / TILE));
    for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) {
      const cx = (i + 0.5) * TILE, cy = (j + 0.5) * TILE;
      if (insideQuad(cx, cy, c.quad)) cellCol[j * N + i] = c;
    }
  }
  const liveCells = cellCol.map((c, idx) => {
    if (!c) return null;
    const i = idx % N, j = Math.floor(idx / N);
    const uv = invBilinear((i + 0.5) * TILE, (j + 0.5) * TILE, c.quad);
    if (!uv) return null;
    return [round5(c.x + uv[0]), round5(c.h * cellH), round5(c.z + uv[1])];
  });
  const at = new Map(cols.map((c) => [c.z * 48 + c.x, c]));
  let stairs = 0;
  for (const c of land) {
    const n = at.get((c.z - 1) * 48 + c.x);
    if (!n || !c.walk || !n.walk || Math.abs(n.h - c.h) !== 1 || !(c.floor === 'path' || n.floor === 'path' || c.floor === 'plaza' || n.floor === 'plaza')) continue;
    const [x0, , x1] = rectOf(c);
    const yTop = Math.min(rectOf(n)[3], rectOf(c)[1]), yBot = Math.max(rectOf(n)[3], rectOf(c)[1]);
    if (yBot > yTop) { paint(x0, yTop - TILE / 2, x1, yBot + TILE / 2, '.'); stairs++; }
  }
  let fenced = 0;
  for (const e of edges) {
    if (e.kind !== 'fence' && e.kind !== 'wall') continue;
    if (e.y < Math.min(e.ha, e.hb)) continue;
    const [p0, p1] = e.seg;
    const bx0 = Math.max(0, Math.floor((Math.min(p0[0], p1[0]) - 8) / TILE)), bx1 = Math.min(N - 1, Math.floor((Math.max(p0[0], p1[0]) + 8) / TILE));
    const by0 = Math.max(0, Math.floor((Math.min(p0[1], p1[1]) - 8) / TILE)), by1 = Math.min(N - 1, Math.floor((Math.max(p0[1], p1[1]) + 8) / TILE));
    for (let j = by0; j <= by1; j++) for (let i = bx0; i <= bx1; i++) {
      if (grid[j][i] === '#') continue;
      if (segHitsRect(p0, p1, i * TILE - 8, j * TILE - 8, (i + 1) * TILE + 8, (j + 1) * TILE + 8)) { grid[j][i] = '#'; fenced++; }
    }
  }
  const tileOf = (c) => { const [x0, y0, x1, y1] = rectOf(c); return [Math.floor((x0 + x1) / 2 / TILE), Math.floor((y0 + y1) / 2 / TILE)]; };
  const byCentre = (a, b) => Math.hypot(a.x - 24, a.z - 24) - Math.hypot(b.x - 24, b.z - 24);
  const spawn = land.filter((c) => c.walk && (c.floor === 'plaza' || c.floor === 'path')).sort(byCentre)[0] ?? land.filter((c) => c.walk).sort(byCentre)[0];
  const [si, sj] = tileOf(spawn);
  grid[sj][si] = 'S';
  const reach = new Set([`${si},${sj}`]);
  for (const q = [[si, sj]]; q.length;) {
    const [i, j] = q.pop();
    for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const k = `${i + a},${j + b}`;
      if (grid[j + b]?.[i + a] && grid[j + b][i + a] !== '#' && !reach.has(k)) { reach.add(k); q.push([i + a, j + b]); }
    }
  }
  const doorCell = land.filter((c) => c.walk && reach.has(tileOf(c).join(','))).sort((a, b) => b.z - a.z || Math.abs(a.x - 24) - Math.abs(b.x - 24))[0];
  const [di, dj] = tileOf(doorCell);
  const doorCells = [[di, dj], [di + 1, dj]].filter(([i, j]) => grid[j]?.[i] && grid[j][i] !== '#');
  const entryCells = [[di, dj - 2], [di + 1, dj - 2]].filter(([i, j]) => grid[j]?.[i] && grid[j][i] !== '#');
  const covered = new Map();
  liveCells.forEach((p, idx) => {
    if (!p) return;
    const id = `${Math.floor(p[0])},${Math.floor(p[2])}`;
    const list = covered.get(id);
    if (list) list.push(idx);
    else covered.set(id, [idx]);
  });
  return { grid, liveCells, stairs, fenced, si, sj, spawn, doorCells, entryCells, reach, land, at, covered };
}

/** 一列 3×3 在画面上盖住的 2D 格的外接矩形。idxs 是这些格的下标。 */
function lotBox(cells, covered) {
  let i0 = N, j0 = N, i1 = -1, j1 = -1;
  const idxs = [];
  for (const c of cells) {
    for (const idx of covered.get(`${c.x},${c.z}`) ?? []) {
      idxs.push(idx);
      const i = idx % N, j = Math.floor(idx / N);
      if (i < i0) i0 = i;
      if (j < j0) j0 = j;
      if (i > i1) i1 = i;
      if (j > j1) j1 = j;
    }
  }
  if (!idxs.length) return null;
  return { col: i0, row: j0, w: i1 - i0 + 1, h: j1 - j0 + 1, idxs };
}

/**
 * 8 块 3×3 建房地。九列同高、列上没有方块、没有 path/plaza/field 地板；
 * 彼此至少隔 1 列；画面矩形整块从出生点走得到，并且矩形外至少有一格可走。
 * 离广场越近越好，出生点作次要排序。
 */
function chooseLots(cols, d) {
  const by = new Map(cols.map((c) => [`${c.x},${c.z}`, c]));
  const plazas = cols.filter((c) => c.floor === 'plaza');
  if (!plazas.length) throw new Error('没有广场，不能选建房地');
  const pcx = plazas.reduce((s, c) => s + c.x, 0) / plazas.length;
  const pcz = plazas.reduce((s, c) => s + c.z, 0) / plazas.length;
  const spawn = d.spawn;
  const reachable = new Set([`${spawn.x},${spawn.z}`]);
  const queue = [[spawn.x, spawn.z]];
  while (queue.length) {
    const [x, z] = queue.pop();
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const id = `${x + dx},${z + dz}`;
      const n = by.get(id);
      if (!n?.walk || reachable.has(id)) continue;
      reachable.add(id);
      queue.push([x + dx, z + dz]);
    }
  }
  const forbidden = new Set([...d.doorCells, ...d.entryCells, [d.si, d.sj]].map(([i, j]) => `${i},${j}`));
  const cands = [];
  for (let z = 0; z <= 45; z++) for (let x = 0; x <= 45; x++) {
    const cells = [];
    let h = -1, ok = true;
    for (let dz = 0; dz < 3 && ok; dz++) for (let dx = 0; dx < 3; dx++) {
      const c = by.get(`${x + dx},${z + dz}`);
      if (!c || c.h <= 0 || c.block) { ok = false; break; }
      if (h < 0) h = c.h;
      else if (c.h !== h) { ok = false; break; }
      if (c.floor === 'path' || c.floor === 'plaza' || c.floor === 'field') { ok = false; break; }
      if (c.floor && c.floor !== 'garden') { ok = false; break; }
      if (!(d.covered.get(`${c.x},${c.z}`)?.length)) { ok = false; break; }
      cells.push(c);
    }
    if (!ok) continue;
    const sides = [
      [[x, z - 1], [x + 1, z - 1], [x + 2, z - 1]],
      [[x, z + 3], [x + 1, z + 3], [x + 2, z + 3]],
      [[x - 1, z], [x - 1, z + 1], [x - 1, z + 2]],
      [[x + 3, z], [x + 3, z + 1], [x + 3, z + 2]],
    ];
    if (!sides.some((edge) => edge.some(([sx, sz]) => reachable.has(`${sx},${sz}`)))) continue;
    const box = lotBox(cells, d.covered);
    if (!box) continue;
    let walk = true;
    for (let j = box.row; j < box.row + box.h && walk; j++) for (let i = box.col; i < box.col + box.w; i++) {
      if (!d.reach.has(`${i},${j}`) || forbidden.has(`${i},${j}`)) walk = false;
    }
    if (!walk) continue;
    let outside = false;
    for (let j = box.row; j < box.row + box.h && !outside; j++) for (let i = box.col; i < box.col + box.w && !outside; i++) {
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const ni = i + di, nj = j + dj;
        const inBox = ni >= box.col && nj >= box.row && ni < box.col + box.w && nj < box.row + box.h;
        if (!inBox && d.reach.has(`${ni},${nj}`)) outside = true;
      }
    }
    if (!outside) continue;
    const dist = Math.hypot(x + 1 - pcx, z + 1 - pcz) + 0.15 * Math.hypot(x + 1 - spawn.x, z + 1 - spawn.z);
    cands.push({ x, z, h, cells, dist, box });
  }
  cands.sort((a, b) => a.dist - b.dist || a.z - b.z || a.x - b.x);
  const picked = [];
  for (const cand of cands) {
    if (picked.some((p) => Math.max(Math.abs(p.x - cand.x), Math.abs(p.z - cand.z)) < 4)) continue;
    if (picked.some((p) => rectsOverlap(p.box, cand.box))) continue;
    picked.push(cand);
    if (picked.length === LOT_COUNT) break;
  }
  if (picked.length < LOT_COUNT) throw new Error(`建房地只找到 ${picked.length} 块，需要 ${LOT_COUNT}`);
  return picked;
}

/** 菜地：和原来一样合并成矩形。avoid 里的画面矩形（建房地）跳过，换更小的形状或下一块。 */
function pickGardens(land, at, grid, forbidden, limit, avoid, si, sj) {
  const gardenCells = land.filter((c) => c.floor === 'garden' && c.walk);
  const gset = new Set(gardenCells.map((c) => `${c.x},${c.z}`));
  const shapes = [[2, 2], [4, 1], [1, 4], [3, 1], [1, 3], [2, 1], [1, 2], [1, 1]];
  const tileOf = (c) => { const [x0, y0, x1, y1] = rectOf(c); return [Math.floor((x0 + x1) / 2 / TILE), Math.floor((y0 + y1) / 2 / TILE)]; };
  const screenOf = (x, z, w, h) => {
    const tiles = [];
    for (let dz = 0; dz < h; dz++) for (let dx = 0; dx < w; dx++) {
      if (!gset.has(`${x + dx},${z + dz}`)) return null;
      const cell = at.get((z + dz) * 48 + (x + dx));
      if (!cell) return null;
      tiles.push(tileOf(cell));
    }
    const i0 = Math.min(...tiles.map((t) => t[0])), i1 = Math.max(...tiles.map((t) => t[0]));
    const j0 = Math.min(...tiles.map((t) => t[1])), j1 = Math.max(...tiles.map((t) => t[1]));
    const sw = i1 - i0 + 1, sh = j1 - j0 + 1;
    if (sw < 1 || sh < 1 || sw * sh > 8) return null;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      if (grid[j]?.[i] === undefined || grid[j][i] === '#' || forbidden.has(`${i},${j}`)) return null;
    }
    return { col: i0, row: j0, w: sw, h: sh };
  };
  const byGardenCentre = (a, b) => Math.hypot(a.x - 24, a.z - 24) - Math.hypot(b.x - 24, b.z - 24);
  const usedG = new Set();
  const screenPlots = [];
  for (const c of gardenCells.slice().sort(byGardenCentre)) {
    const id = `${c.x},${c.z}`;
    if (usedG.has(id)) continue;
    for (const [w, h] of shapes) {
      let free = true;
      for (let dz = 0; dz < h && free; dz++) for (let dx = 0; dx < w; dx++) if (!gset.has(`${c.x + dx},${c.z + dz}`) || usedG.has(`${c.x + dx},${c.z + dz}`)) free = false;
      if (!free) continue;
      const box = screenOf(c.x, c.z, w, h);
      if (!box || avoid.some((r) => rectsOverlap(r, box))) continue;
      for (let dz = 0; dz < h; dz++) for (let dx = 0; dx < w; dx++) usedG.add(`${c.x + dx},${c.z + dz}`);
      const cx = box.col + (box.w - 1) / 2, cy = box.row + (box.h - 1) / 2;
      screenPlots.push({ ...box, dist: Math.hypot(cx - si, cy - sj) });
      break;
    }
  }
  screenPlots.sort((a, b) => a.dist - b.dist || a.row - b.row || a.col - b.col);
  const occ = new Set();
  const kept = [];
  for (const p of screenPlots) {
    const cells = [];
    let clash = false;
    for (let j = p.row; j < p.row + p.h && !clash; j++) for (let i = p.col; i < p.col + p.w; i++) {
      const key = `${i},${j}`;
      if (occ.has(key)) clash = true;
      else cells.push(key);
    }
    if (clash) continue;
    for (const key of cells) occ.add(key);
    kept.push(p);
    if (kept.length === limit) break;
  }
  return { gardenCells, kept };
}

const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const ctx = await browser.newContext({ viewport: { width: SIZE, height: SIZE }, deviceScaleFactor: 1, permissions: [] });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.error('page error:', e.message));
const qs = A.code ? `t=${encodeURIComponent(A.code)}` : `seed=${A.seed ?? 7}`;
await page.goto(`${url}/spike-wa/index.html?${qs}`);
await page.waitForFunction(() => window.__bake?.ready, null, { timeout: 120_000 });
const POSE = { yaw: 0, pitch: 60, zoom: 1, target: [24, 0, 24] };
// 先摆好相机，才能用列的画面四边形选建房地。选完清掉菜地，再截正式的图。
await page.evaluate((p) => window.__bake.shot(p, 1), POSE);
let cols = await page.evaluate(() => window.__bake.columns());
let edges = await page.evaluate(() => window.__bake.edges());
const cellH = await page.evaluate(() => window.__bake.cellH);
if (typeof cellH !== 'number' || !(cellH > 0)) throw new Error('页面没有导出 cellH');
let planned = [];
let cleared = 0;
if (!A.code) {
  planned = chooseLots(cols, derive(cols, edges, cellH));
  const gardenCells = planned.flatMap((lot) => lot.cells.filter((c) => c.floor === 'garden').map((c) => [c.x, c.z]));
  cleared = await page.evaluate((cells) => window.__bake.clearFloors(cells), gardenCells);
}
await page.evaluate((p) => window.__bake.shot(p, 3), POSE);
await page.screenshot({ path: path.join(out, 'base.png') });
await page.evaluate(() => window.__bake.setBare(true));
await page.evaluate((p) => window.__bake.shot(p, 3), POSE);
await page.screenshot({ path: path.join(out, 'bare.png') });
await page.evaluate(() => window.__bake.setBare(false));
cols = await page.evaluate(() => window.__bake.columns());
edges = await page.evaluate(() => window.__bake.edges());
const code = await page.evaluate(() => window.__bake.code());
const sparse = await page.evaluate(() => window.__bake.sparse());
await browser.close();

const d = derive(cols, edges, cellH);
const { grid, liveCells, stairs, fenced, si, sj, doorCells, entryCells, land, at } = d;
const finalBy = new Map(cols.map((c) => [`${c.x},${c.z}`, c]));
const finalLots = planned.map((lot) => {
  const cells = lot.cells.map((c) => {
    const now = finalBy.get(`${c.x},${c.z}`);
    if (!now) throw new Error(`建房地列丢了 ${c.x},${c.z}`);
    if (now.h !== lot.h || now.block || now.floor) throw new Error(`建房地列 ${c.x},${c.z} 清完之后不对：h=${now.h} floor=${now.floor} block=${now.block}`);
    return now;
  });
  const box = lotBox(cells, d.covered);
  if (!box) throw new Error(`建房地 ${lot.x},${lot.z} 没有 2D 格`);
  for (let j = box.row; j < box.row + box.h; j++) for (let i = box.col; i < box.col + box.w; i++) {
    if (!grid[j] || grid[j][i] === '#') throw new Error(`建房地画面矩形 ${i},${j} 不能走`);
  }
  return { x: lot.x, z: lot.z, h: lot.h, cells, box };
});
const doors = {
  exits: A['exit-url'] ? [{ name: 'door-1', url: A['exit-url'], cells: doorCells }] : [],
  entries: entryCells.length ? [{ name: 'entry-1', cells: entryCells }] : [],
};

// 4. 前景（人走到房子、树后面时被挡住）：A(完整小镇) 与 B(bare 版) 逐像素 diff，不同的像素就是立在地上的东西；
// 其中画在某个占地格子半高处北缘（cut 线，画面上方）之上的部分才放进 fg.png——格子下半部分不放，
// 否则人站在房子正南面也会被盖住。
const { default: sharp } = await import(path.resolve(A.sharp ?? 'node_modules/sharp/lib/index.js'));
const rawOf = async (f) => (await sharp(f).ensureAlpha().raw().toBuffer({ resolveWithObject: true }));
const imgA = await rawOf(path.join(out, 'base.png'));
const imgB = await rawOf(path.join(out, 'bare.png'));
const W = imgA.info.width, H = imgA.info.height;
const pxA = imgA.data, pxB = imgB.data;
const mask = new Uint8Array(W * H);
const MARGIN = 6;
for (const c of cols) {
  if (!c.block) continue;
  const [a0, a1] = c.cut;
  const x0 = Math.max(0, Math.floor(Math.min(a0[0], a1[0]) - MARGIN));
  const x1 = Math.min(W - 1, Math.ceil(Math.max(a0[0], a1[0]) + MARGIN));
  for (let x = x0; x <= x1; x++) {
    const t = Math.abs(a1[0] - a0[0]) < 1e-6 ? 0 : (x - a0[0]) / (a1[0] - a0[0]);
    const yEdge = a0[1] + (a1[1] - a0[1]) * Math.min(1, Math.max(0, t));
    const yTop = Math.max(0, Math.floor(yEdge));
    for (let y = 0; y < yTop; y++) mask[y * W + x] = 1;
  }
}
const fg = Buffer.alloc(W * H * 4);
let fgPx = 0, diffPx = 0;
for (let p = 0; p < W * H; p++) {
  const o = p * 4;
  const diff = Math.max(Math.abs(pxA[o] - pxB[o]), Math.abs(pxA[o + 1] - pxB[o + 1]), Math.abs(pxA[o + 2] - pxB[o + 2]), Math.abs(pxA[o + 3] - pxB[o + 3]));
  if (diff > 16) {
    diffPx++;
    if (mask[p] && pxA[o + 3] > 0) { fg[o] = pxA[o]; fg[o + 1] = pxA[o + 1]; fg[o + 2] = pxA[o + 2]; fg[o + 3] = pxA[o + 3]; fgPx++; }
  }
}
await sharp(fg, { raw: { width: W, height: H, channels: 4 } }).png().toFile(path.join(out, 'fg.png'));

if (A.check) {
  const red = Buffer.alloc(W * H * 4);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    if (grid[j][i] !== '#') continue;
    for (let y = j * TILE; y < (j + 1) * TILE; y++) for (let x = i * TILE; x < (i + 1) * TILE; x++) {
      const o = (y * W + x) * 4; red[o] = 255; red[o + 3] = 70;
    }
  }
  const basePng = await sharp(path.join(out, 'base.png')).png().toBuffer();
  const redPng = await sharp(red, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer();
  const fgPng = await sharp(path.join(out, 'fg.png')).png().toBuffer();
  await sharp(basePng).composite([{ input: redPng, blend: 'over' }, { input: fgPng, blend: 'over' }]).png().toFile(A.check);
}

fs.writeFileSync(path.join(out, 'live.json'), JSON.stringify({
  version: 1,
  code,
  pose: POSE,
  image: SIZE,
  tile: TILE,
  cols: N,
  rows: N,
  cells: liveCells,
}));
fs.writeFileSync(path.join(out, 'bake.json'), JSON.stringify({ cols: N, rows: N, tile: TILE }));
fs.writeFileSync(path.join(out, 'walk.json'), JSON.stringify({ cols: N, rows: N, grid: grid.map((r) => r.join('')) }));
fs.writeFileSync(path.join(out, 'doors.json'), JSON.stringify(doors));
fs.writeFileSync(path.join(out, 'town.code.txt'), code);

const forbidden = new Set([...doorCells, ...entryCells, [si, sj]].map(([i, j]) => `${i},${j}`));
const gardenLimit = A.code ? 24 : GARDEN_LIMIT;
const gardens = pickGardens(land, at, grid, forbidden, gardenLimit, finalLots.map((l) => l.box), si, sj);
const plots = [
  ...gardens.kept.map((p, n) => ({ name: `plot-${n + 1}`, kind: 'garden', col: p.col, row: p.row, w: p.w, h: p.h })),
  ...finalLots.map((lot, n) => ({ name: `plot-${17 + n}`, kind: 'lot', col: lot.box.col, row: lot.box.row, w: lot.box.w, h: lot.box.h })),
];
const plotsOut = { tile: TILE, plots };
fs.writeFileSync(path.join(out, 'plots.json'), JSON.stringify(plotsOut));

if (!A.code) {
  const spec = { version: 1, lots: {}, cells: {} };
  finalLots.forEach((lot, n) => {
    const name = `plot-${17 + n}`;
    spec.lots[name] = { color: n, cols: lot.cells.map((c) => [c.x, c.z, c.h]) };
    for (const c of lot.cells) {
      const idxs = (d.covered.get(`${c.x},${c.z}`) ?? []).slice().sort((a, b) => a - b);
      if (!idxs.length) throw new Error(`列 ${c.x},${c.z} 没有 2D 格`);
      spec.cells[`${c.x},${c.z}`] = idxs;
    }
  });
  fs.writeFileSync(path.join(out, 'build.json'), JSON.stringify(spec));
}

const walk = grid.flat().filter((v) => v !== '#').length;
const liveFilled = liveCells.reduce((n, c) => n + (c ? 1 : 0), 0);
console.log(JSON.stringify({
  out, tiles: N * N, walkable: walk, stairs, fenced, fgPx, diffPx, spawn: [si, sj], door: doorCells, entry: entryCells,
  codeChars: code.length, gardens: gardens.gardenCells.length, plots: plotsOut.plots.length, lots: finalLots.length,
  cleared, sparse, live: liveFilled,
}));

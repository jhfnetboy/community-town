#!/usr/bin/env node
// 把一个 Little City 小镇烘焙成 make-map.mjs 认的输入：base.png、fg.png（暂时全透明）、bake.json、walk.json、doors.json。
//   node spike-wa/bake.mjs --url http://127.0.0.1:5179 --out <目录> [--seed 7 | --code <分享码>] [--exit-url <门通往的地址>]
// 需要 vite 开着（pnpm exec vite --port 5179）。画面 3072×3072，切成 96×96 个 32px 格子。
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const A = {};
for (let i = 2; i < process.argv.length; i += 2) A[process.argv[i].slice(2)] = process.argv[i + 1];
const url = A.url ?? 'http://127.0.0.1:5179';
const out = path.resolve(A.out ?? 'out');
const SIZE = 3072, TILE = 32, N = SIZE / TILE;
fs.mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const ctx = await browser.newContext({ viewport: { width: SIZE, height: SIZE }, deviceScaleFactor: 1, permissions: [] });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.error('page error:', e.message));
const qs = A.code ? `t=${encodeURIComponent(A.code)}` : `seed=${A.seed ?? 7}`;
await page.goto(`${url}/spike-wa/index.html?${qs}`);
await page.waitForFunction(() => window.__bake?.ready, null, { timeout: 120_000 });
await page.evaluate(() => window.__bake.shot({ yaw: 0, pitch: 60, zoom: 1, target: [24, 0, 24] }, 3));
await page.screenshot({ path: path.join(out, 'base.png') });
const cols = await page.evaluate(() => window.__bake.columns());
const code = await page.evaluate(() => window.__bake.code());
await browser.close();

// 1. 碰撞：每个 32px 格子默认不能走；地面顶面从远到近、从低到高依次涂上去，格子中心落在哪一格顶面里就听它的。
const grid = Array.from({ length: N }, () => new Array(N).fill('#'));
const rectOf = (c) => {
  const xs = c.quad.map((p) => p[0]), ys = c.quad.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};
const paint = (x0, y0, x1, y1, v) => {
  for (let j = Math.max(0, Math.floor(y0 / TILE)); j < Math.min(N, Math.ceil(y1 / TILE)); j++)
    for (let i = Math.max(0, Math.floor(x0 / TILE)); i < Math.min(N, Math.ceil(x1 / TILE)); i++) {
      const cx = (i + 0.5) * TILE, cy = (j + 0.5) * TILE;
      if (cx >= x0 && cx < x1 && cy >= y0 && cy < y1) grid[j][i] = v;
    }
};
const land = cols.filter((c) => c.h > 0).sort((a, b) => a.z - b.z || a.h - b.h);
for (const c of land) { const [x0, y0, x1, y1] = rectOf(c); paint(x0, y0, x1, y1, c.walk ? '.' : '#'); }
// 台阶：南北相邻、差一层、两边都能走且至少一边是路的，把中间露出来的崖面也算能走（游戏里那里画着台阶）。
const at = new Map(cols.map((c) => [c.z * 48 + c.x, c]));
let stairs = 0;
for (const c of land) {
  const n = at.get((c.z - 1) * 48 + c.x);
  if (!n || !c.walk || !n.walk || Math.abs(n.h - c.h) !== 1 || !(c.floor === 'path' || n.floor === 'path' || c.floor === 'plaza' || n.floor === 'plaza')) continue;
  const [x0, , x1] = rectOf(c);
  const yTop = Math.min(rectOf(n)[3], rectOf(c)[1]), yBot = Math.max(rectOf(n)[3], rectOf(c)[1]);
  if (yBot > yTop) { paint(x0, yTop - TILE / 2, x1, yBot + TILE / 2, '.'); stairs++; }
}

// 2. 出生点：离岛中心最近的广场或路。
const tileOf = (c) => { const [x0, y0, x1, y1] = rectOf(c); return [Math.floor((x0 + x1) / 2 / TILE), Math.floor((y0 + y1) / 2 / TILE)]; };
const byCentre = (a, b) => Math.hypot(a.x - 24, a.z - 24) - Math.hypot(b.x - 24, b.z - 24);
const spawn = land.filter((c) => c.walk && (c.floor === 'plaza' || c.floor === 'path')).sort(byCentre)[0] ?? land.filter((c) => c.walk).sort(byCentre)[0];
const [si, sj] = tileOf(spawn);
grid[sj][si] = 'S';

// 3. 一扇门：最南边那格能走的沙滩/草地，踩上去去像素小岛；同一格也是从别处进来的入口。
// 只在出生点走得到的那片区域里挑（孤立的小沙滩不算）。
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
const doors = {
  exits: A['exit-url'] ? [{ name: 'door-1', url: A['exit-url'], cells: doorCells }] : [],
  entries: entryCells.length ? [{ name: 'entry-1', cells: entryCells }] : [],
};

// 4. 前景（人走到房子后面时被房子挡住）这一版先不做：给一张全透明的图。
const { default: sharp } = await import(path.resolve(A.sharp ?? 'node_modules/sharp/lib/index.js'));
await sharp({ create: { width: SIZE, height: SIZE, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toFile(path.join(out, 'fg.png'));

fs.writeFileSync(path.join(out, 'bake.json'), JSON.stringify({ cols: N, rows: N, tile: TILE }));
fs.writeFileSync(path.join(out, 'walk.json'), JSON.stringify({ cols: N, rows: N, grid: grid.map((r) => r.join('')) }));
fs.writeFileSync(path.join(out, 'doors.json'), JSON.stringify(doors));
fs.writeFileSync(path.join(out, 'town.code.txt'), code);
const walk = grid.flat().filter((v) => v !== '#').length;
console.log(JSON.stringify({ out, tiles: N * N, walkable: walk, stairs, spawn: [si, sj], door: doorCells, entry: entryCells, codeChars: code.length }));

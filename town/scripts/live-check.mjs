#!/usr/bin/env node
// 校验 live.json：同一分享码打开 spike-wa，按烘焙机位、3072 视口，
// 用 view.worldToScreen 把每个非 null 格子投回屏幕，和格子中心比。
// 最大误差 < 4px 才算过，否则退出码 1。
//   node town/scripts/live-check.mjs [--url http://127.0.0.1:5181] [--live <live.json>]
// 无头浏览器不申请摄像头、麦克风。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const A = {};
for (let i = 2; i < process.argv.length; i += 2) A[process.argv[i].slice(2)] = process.argv[i + 1];
const here = path.dirname(fileURLToPath(import.meta.url));
const url = A.url ?? 'http://127.0.0.1:5181';
const livePath = path.resolve(A.live ?? path.join(here, '../../experiments/littlecity/out/live.json'));
const live = JSON.parse(fs.readFileSync(livePath, 'utf8'));
if (live.version !== 1 || !Array.isArray(live.cells) || live.cells.length !== live.cols * live.rows) {
  console.error('live.json 格式不对');
  process.exit(1);
}
if (!live.code || !live.pose) {
  console.error('live.json 缺少 code 或 pose');
  process.exit(1);
}

const pwCandidates = [
  path.resolve(here, '../../experiments/littlecity/node_modules/playwright/index.mjs'),
  path.resolve(here, '../../../../littlecity.io/node_modules/playwright/index.mjs'),
];
const pwPath = pwCandidates.find((p) => fs.existsSync(p));
if (!pwPath) {
  console.error('找不到 playwright');
  process.exit(1);
}
const { chromium } = await import(pathToFileURL(pwPath).href);

const SIZE = live.image ?? 3072;
const TILE = live.tile ?? 32;
const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const ctx = await browser.newContext({ viewport: { width: SIZE, height: SIZE }, deviceScaleFactor: 1, permissions: [] });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.error('page error:', e.message));
await page.goto(`${url}/spike-wa/index.html?t=${encodeURIComponent(live.code)}`);
await page.waitForFunction(() => window.__bake?.ready, null, { timeout: 120_000 });
await page.evaluate((p) => window.__bake.shot(p, 1), live.pose);

const samples = [];
for (let n = 0; n < live.cells.length; n++) {
  const c = live.cells[n];
  if (!c) continue;
  const i = n % live.cols, j = Math.floor(n / live.cols);
  samples.push({ i, j, p: c });
}
const projected = await page.evaluate((pts) => pts.map((p) => window.__bake.worldToScreen(p)), samples.map((s) => s.p));
await browser.close();

let max = 0, sum = 0, worst = null;
for (let k = 0; k < samples.length; k++) {
  const [sx, sy] = projected[k];
  const cx = (samples[k].i + 0.5) * TILE, cy = (samples[k].j + 0.5) * TILE;
  const e = Math.hypot(sx - cx, sy - cy);
  sum += e;
  if (e > max) { max = e; worst = { ...samples[k], sx, sy, e }; }
}
const mean = samples.length ? sum / samples.length : 0;
console.log(`非空格子 ${samples.length} / ${live.cells.length}  最大误差 ${max.toFixed(4)}px  平均误差 ${mean.toFixed(4)}px`);
if (worst) console.log(`最差格子 [${worst.i},${worst.j}] 世界 ${JSON.stringify(worst.p)} 投到 (${worst.sx.toFixed(2)}, ${worst.sy.toFixed(2)})`);
if (!(max < 4)) {
  console.error(`最大误差 ${max.toFixed(4)}px ≥ 4px`);
  process.exit(1);
}

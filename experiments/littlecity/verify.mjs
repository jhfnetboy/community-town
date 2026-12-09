#!/usr/bin/env node
// verify.mjs：在真的 WorkAdventure 里无头走一遍烘焙出来的 Little City 小镇。
//   node verify.mjs --host https://<DOMAIN> [--shots shots]
// 不给摄像头、麦克风、屏幕权限；进门时只点文字恰好是 Save / Continue / Next / Got it / Skip 的按钮，用 Escape 关掉教程。
// 位置来自地图脚本 track.js 打到控制台的 PAPERBAKE_POS。
// 检查：1) 出生在出生格；2) 四个方向按住方向键，要么走动、要么在不能走的格子前停下（不会走进红格）；
//      3) 点门那一格，走过去后跳到门通往的地图。
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const HOST = arg('host');
if (!HOST) { console.error('usage: node verify.mjs --host https://<DOMAIN>'); process.exit(2); }
const here = path.dirname(new URL(import.meta.url).pathname);
const shots = path.resolve(arg('shots', path.join(here, 'shots')));
fs.mkdirSync(shots, { recursive: true });
const G = JSON.parse(fs.readFileSync(path.join(here, 'out/walk.json'), 'utf8')).grid;
const D = JSON.parse(fs.readFileSync(path.join(here, 'out/doors.json'), 'utf8'));
const TILE = 32, OK = ['Save', 'Continue', 'Next', 'Got it', 'Skip'];
const walkable = (i, j) => G[j]?.[i] !== undefined && G[j][i] !== '#';
const result = { steps: [] };
const note = (name, data) => { result.steps.push({ name, ...data }); console.log(name, JSON.stringify(data)); };

const browser = await chromium.launch({ headless: true, args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: [] });
const page = await ctx.newPage();
let pos = null;
page.on('console', (m) => { const t = m.text(); if (t.startsWith('PAPERBAKE_POS ')) pos = JSON.parse(t.slice(14)); });
const shot = (n) => page.screenshot({ path: path.join(shots, n + '.png') });
const cellOf = (p) => [Math.floor(p.x / TILE), Math.floor((p.y + 8) / TILE)];
const toScreen = (x, y) => page.evaluate(([x, y]) => window.e2eHooks.gameToBrowserCoordinates({ x, y }), [x, y]);

await page.goto(`${HOST}/~/littletown/little-town.wam`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('input[name=fname]', { timeout: 90000 });
await page.fill('input[name=fname]', 'Walker');
for (let i = 0, idle = 0; i < 40 && idle < 4 && !pos; i++) {
  await page.waitForTimeout(1200);
  const c = await page.evaluate((OK) => { const b = [...document.querySelectorAll('button')].find((x) => x.offsetParent && !x.disabled && OK.includes(x.innerText.trim())); if (b) b.click(); return !!b; }, OK);
  idle = c ? 0 : idle + 1;
}
for (let t = Date.now(); !pos && Date.now() - t < 30000;) await page.waitForTimeout(200);
if (!pos) { await shot('99-no-position'); throw new Error('no position: track.js not loaded?'); }
for (let i = 0; i < 12; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(250); }
const s = G.flatMap((r, j) => [...r].map((c, i) => (c === 'S' ? [i, j] : null))).find(Boolean);
note('spawn', { cell: cellOf(pos), expected: s, ok: Math.abs(cellOf(pos)[0] - s[0]) <= 1 && Math.abs(cellOf(pos)[1] - s[1]) <= 1 });
const me = await toScreen(pos.x, pos.y);
await page.mouse.click(me.x, me.y);
await page.waitForTimeout(600);
await shot('01-spawn');

// 按住方向键直到停下；停下时，前方那格应该是红格（不能走）或地图边。
let illegal = 0;
for (const key of ['ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'ArrowLeft']) {
  const start = { ...pos }; let last = { ...pos }, lastMove = Date.now(); const t0 = Date.now(); const seen = new Set();
  await page.keyboard.down(key);
  while (Date.now() - t0 < 6000) {
    await page.waitForTimeout(30);
    const c = cellOf(pos); seen.add(c.join(','));
    if (!walkable(c[0], c[1])) illegal++;
    if (Math.abs(pos.x - last.x) + Math.abs(pos.y - last.y) > 0.5) { last = { ...pos }; lastMove = Date.now(); } else if (Date.now() - lastMove > 900) break;
  }
  await page.keyboard.up(key);
  await page.waitForTimeout(300);
  const c = cellOf(pos); const d = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[key];
  note('walk ' + key, { from: cellOf(start), to: c, moved: Math.round(Math.hypot(pos.x - start.x, pos.y - start.y)), aheadWalkable: walkable(c[0] + d[0], c[1] + d[1]), cells: seen.size });
}
note('never inside a blocked cell', { samplesInBlocked: illegal, ok: illegal === 0 });
await shot('02-walked');

// 门：点门那一格，WorkAdventure 自己找路走过去，踩上去就换图。
if (D.exits[0] && !process.argv.includes('--no-door')) {
  const [di, dj] = D.exits[0].cells[0];
  // 在走路网格上找一条到门的路，每次点路上还在画面里的最远一格，WorkAdventure 自己走过去。
  const bfs = (from) => {
    const prev = new Map([[from.join(','), null]]);
    for (const q = [from]; q.length;) {
      const [i, j] = q.shift();
      if (i === di && j === dj) break;
      for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const k = `${i + a},${j + b}`; if (walkable(i + a, j + b) && !prev.has(k)) { prev.set(k, [i, j]); q.push([i + a, j + b]); } }
    }
    const path = []; for (let c = [di, dj]; c; c = prev.get(c.join(','))) path.unshift(c);
    return prev.has(`${di},${dj}`) ? path : null;
  };
  // 无头浏览器里点地面寻路没有反应，所以沿 BFS 找到的路，一段一段按住方向键走过去。
  const before = page.url();
  let changed = false, runs = 0;
  const KEY = { '1,0': 'ArrowRight', '-1,0': 'ArrowLeft', '0,1': 'ArrowDown', '0,-1': 'ArrowUp' };
  for (let round = 0; round < 80 && !changed; round++) {
    const path = bfs(cellOf(pos));
    if (!path) { note('door unreachable', { from: cellOf(pos) }); break; }
    if (path.length < 2) { await page.waitForTimeout(1500); changed = page.url() !== before; break; }
    const [dx, dy] = [path[1][0] - path[0][0], path[1][1] - path[0][1]];
    let k = 1; while (k + 1 < path.length && path[k + 1][0] - path[k][0] === dx && path[k + 1][1] - path[k][1] === dy) k++;
    const [ti, tj] = path[k];
    const cx = ti * TILE + 16, cy = tj * TILE + 16 - 8;   // 身体中点 (x, y + 8) 对准格子中心
    const done = () => (dx ? Math.abs(pos.x - cx) < 5 || Math.sign(cx - pos.x) !== dx : Math.abs(pos.y - cy) < 5 || Math.sign(cy - pos.y) !== dy);
    const key = KEY[`${dx},${dy}`];
    await page.keyboard.down(key); runs++;
    for (let t = Date.now(); Date.now() - t < 8000 && !done(); ) { await page.waitForTimeout(15); if (page.url() !== before) { changed = true; break; } }
    await page.keyboard.up(key);
    await page.waitForTimeout(150);
    if (page.url() !== before) changed = true;
  }
  await page.waitForTimeout(6000);
  note('door', { target: D.exits[0].url, url: page.url(), changed, runs, lastCell: pos && cellOf(pos) });
  await shot('03-after-door');
}
fs.writeFileSync(path.join(shots, 'verify.json'), JSON.stringify(result, null, 1));
await browser.close();

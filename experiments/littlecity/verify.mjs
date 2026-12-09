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

// 门：沿走路网格上的 BFS 路走到门那一格，踩上去就换图。
// 走路模型（同 island-bake 的 verify）：身体 16×16（x-8..x+8, y..y+16），格中心是 (x, y+8)。
// 每段直路走完后要重新对中到格中心——不对中就横向走会蹭到旁边红格的角，旧版就卡在这里。
if (D.exits[0] && !process.argv.includes('--no-door')) {
  const [di, dj] = D.exits[0].cells[0];
  const route = (from, to) => {
    const prev = new Map([[from.join(','), null]]);
    for (const q = [from]; q.length;) {
      const [i, j] = q.shift();
      if (i === to[0] && j === to[1]) break;
      for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const k = `${i + a},${j + b}`; if (walkable(i + a, j + b) && !prev.has(k)) { prev.set(k, [i, j]); q.push([i + a, j + b]); } }
    }
    if (!prev.has(to.join(','))) return null;
    const cells = []; for (let c = to; c; c = prev.get(c.join(','))) cells.unshift(c);
    const runs = [];
    for (let k = 1; k < cells.length; k++) {
      const d = [cells[k][0] - cells[k - 1][0], cells[k][1] - cells[k - 1][1]];
      if (runs.length && runs.at(-1).d[0] === d[0] && runs.at(-1).d[1] === d[1]) runs.at(-1).to = cells[k];
      else runs.push({ d, to: cells[k] });
    }
    return runs;
  };
  // 轻点方向键挪到 (tx, ty) 5px 内（避免按住冲过头把 16px 的身体蹭进旁边格）。
  const settle = async (tx, ty) => {
    for (let n = 0; n < 12; n++) {
      const dx = tx - pos.x, dy = ty - pos.y;
      if (Math.abs(dx) <= 5 && Math.abs(dy) <= 5) return;
      const key = Math.abs(dx) > 5 ? (dx > 0 ? 'ArrowRight' : 'ArrowLeft') : (dy > 0 ? 'ArrowDown' : 'ArrowUp');
      await page.keyboard.down(key); await page.waitForTimeout(Math.min(120, 15 + 2 * Math.max(Math.abs(dx), Math.abs(dy)))); await page.keyboard.up(key);
      await page.waitForTimeout(250);
    }
  };
  // 按住方向键直到 done(pos)、900ms 没动（被挡住）或超时。
  const hold = async (key, done, maxMs = 15000) => {
    const start = Date.now(); let last = { ...pos }, lastMove = Date.now(), why = 'timeout';
    await page.keyboard.down(key);
    while (Date.now() - start < maxMs) {
      await page.waitForTimeout(25);
      if (done(pos)) { why = 'reached'; break; }
      if (page.url() !== before) { why = 'exited'; break; }
      if (Math.abs(pos.x - last.x) + Math.abs(pos.y - last.y) > 0.5) { last = { ...pos }; lastMove = Date.now(); }
      else if (Date.now() - lastMove > 900) { why = 'blocked'; break; }
    }
    await page.keyboard.up(key);
    await page.waitForTimeout(300);
    return why;
  };
  const before = page.url();
  let changed = false, runs = 0;
  for (let round = 0; round < 40 && !changed; round++) {
    const from = cellOf(pos);
    const segs = route(from, [di, dj]);
    if (!segs) { note('door unreachable', { from }); break; }
    if (!segs.length) { await page.waitForTimeout(1500); changed = page.url() !== before; break; }
    await settle(from[0] * TILE + 16, from[1] * TILE + 16 - 8);
    for (const r of segs) {
      const tx = r.to[0] * TILE + 16, ty = r.to[1] * TILE + 16 - 8;
      const key = r.d[0] > 0 ? 'ArrowRight' : r.d[0] < 0 ? 'ArrowLeft' : r.d[1] > 0 ? 'ArrowDown' : 'ArrowUp';
      const done = r.d[0] > 0 ? (p) => p.x >= tx - 12 : r.d[0] < 0 ? (p) => p.x <= tx + 12 : r.d[1] > 0 ? (p) => p.y >= ty - 12 : (p) => p.y <= ty + 12;
      const why = await hold(key, done); runs++;
      if (page.url() !== before) { changed = true; break; }
      if (why !== 'reached') break;   // 卡住：下一轮从当前位置重新 BFS
      await settle(tx, ty);
      if (page.url() !== before) { changed = true; break; }
    }
  }
  await page.waitForTimeout(6000);
  note('door', { target: D.exits[0].url, url: page.url(), changed, runs, lastCell: pos && cellOf(pos) });
  await shot('03-after-door');
}
fs.writeFileSync(path.join(shots, 'verify.json'), JSON.stringify(result, null, 1));
await browser.close();

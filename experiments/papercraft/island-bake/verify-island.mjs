#!/usr/bin/env node
// verify-island.mjs: walk the uploaded paper island in a real WorkAdventure, headless (after bake/verify.mjs).
//
//   node verify-island.mjs [--url https://.../~/paperisland/paper-island.wam] [--shots shots] [--only entry]
//
// No camera, microphone or screen permission is granted. On the way in it only clicks buttons whose text is exactly
// Save / Continue / Next / Got it / Skip, closes the tutorial with Escape, then walks with held arrow keys along routes
// found on out/walk.json. The player's position comes from track.js (the map's script) through the console.
import { chromium } from 'playwright';
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const HOST = 'https://often-priced-then-monster.trycloudflare.com';
const URL_ = arg('url', `${HOST}/~/paperisland/paper-island.wam`);
const ONLY = arg('only', '');
const shots = path.resolve(arg('shots', 'shots'));
fs.mkdirSync(shots, { recursive: true });
const TILE = 32, OK = ['Save', 'Continue', 'Next', 'Got it', 'Skip'];
const G = JSON.parse(fs.readFileSync('out/walk.json', 'utf8')).grid, COLS = G[0].length, ROWS = G.length;
const LAYOUT = JSON.parse(fs.readFileSync('../island/LAYOUT.json', 'utf8'));
const bake = JSON.parse(fs.readFileSync('out/bake/bake.json', 'utf8'));
const walkable = (i, j) => i >= 0 && j >= 0 && i < COLS && j < ROWS && G[j][i] !== '#';
const result = { url: URL_, steps: [] };
const note = (name, data) => { result.steps.push({ name, ...data }); console.log(name, JSON.stringify(data)); };

// fg alpha per cell (how much of a cell the foreground layer covers), for the "behind" / "not covered" checks
const fgRaw = await sharp('out/bake/fg.png').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const fgCover = (x0, y0, w, h) => { let n = 0, t = 0; for (let y = Math.max(0, y0); y < Math.min(fgRaw.info.height, y0 + h); y++) for (let x = Math.max(0, x0); x < Math.min(fgRaw.info.width, x0 + w); x++) { t++; if (fgRaw.data[(y * fgRaw.info.width + x) * 4 + 3] > 40) n++; } return t ? +(n / t).toFixed(3) : 0; };

const browser = await chromium.launch({ headless: true, args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });   // permissions: none
const page = await ctx.newPage();
let pos = null, posN = 0;
const errors = [];
page.on('console', (m) => {
  const t = m.text();
  if (t.startsWith('PAPERBAKE_POS ')) { pos = JSON.parse(t.slice(14)); posN++; }
  else if (m.type() === 'error' && /paperisland|tileset|tmj|wam|map/i.test(t)) errors.push(t.slice(0, 200));
});
const shot = async (name) => { await page.screenshot({ path: path.join(shots, name + '.png') }); };
// the walking body is 16 x 16 px: x - 8 .. x + 8, y .. y + 16 (measured: pushing north stops at y = the cell's top edge,
// pushing south at y = the next cell's top - 16), so its middle is (x, y + 8)
const BODY_DY = 8;
const cellOf = (p) => [Math.floor(p.x / TILE), Math.floor((p.y + BODY_DY) / TILE)];

async function enter(url, nameForm = true) {
  const t0 = Date.now(); pos = null;
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const clicked = [];
  if (nameForm) {
    await page.waitForSelector('input[name=fname]', { timeout: 90000 });
    await page.fill('input[name=fname]', 'Paper');
  }
  for (let i = 0, idle = 0; i < 40 && idle < 4; i++) {
    await page.waitForTimeout(1200);
    const c = await page.evaluate((OK) => {
      const b = [...document.querySelectorAll('button')].find((x) => x.offsetParent && !x.disabled && OK.includes(x.innerText.trim()));
      if (b) b.click();
      return b ? b.innerText.trim() : null;
    }, OK);
    if (c) { clicked.push(c); idle = 0; } else idle++;
    if (pos) break;
  }
  const tIn = Date.now();
  while (!pos && Date.now() - tIn < 30000) await page.waitForTimeout(200);
  if (!pos) { await shot('99-no-position'); throw new Error('no position reported: is track.js loaded?'); }
  const tutorialUp = () => page.evaluate(() => [...document.querySelectorAll('button')].some((x) => x.offsetParent && /tutorial/i.test(x.innerText)));
  let tutorial = 'never shown';
  for (let i = 0; i < 40; i++) {
    if (await tutorialUp()) { await page.keyboard.press('Escape'); await page.waitForTimeout(700); tutorial = (await tutorialUp()) ? 'still open' : 'closed with Escape'; if (tutorial !== 'still open') break; }
    else if (tutorial !== 'never shown') break;
    await page.waitForTimeout(250);
  }
  const me = await toScreen(pos.x, pos.y);
  await page.mouse.click(me.x, me.y);       // focus the canvas on his own feet: a click-to-walk has nowhere to go
  await page.waitForTimeout(600);
  return { ms: Date.now() - t0, clicked, tutorial };
}
const toScreen = (x, y) => page.evaluate(([x, y]) => window.e2eHooks.gameToBrowserCoordinates({ x, y }), [x, y]);

// hold a key until done(pos), no progress for 900 ms (blocked) or the time runs out
async function hold(key, done, maxMs = 12000) {
  const start = Date.now(); let last = { ...pos }, lastMove = Date.now(), why = 'timeout';
  await page.keyboard.down(key);
  while (Date.now() - start < maxMs) {
    await page.waitForTimeout(25);
    if (done(pos)) { why = 'reached'; break; }
    if (Math.abs(pos.x - last.x) + Math.abs(pos.y - last.y) > 0.5) { last = { ...pos }; lastMove = Date.now(); }
    else if (Date.now() - lastMove > 900) { why = 'blocked'; break; }
  }
  await page.keyboard.up(key);
  await page.waitForTimeout(300);
  return { why, ms: Date.now() - start, at: { x: Math.round(pos.x), y: Math.round(pos.y) }, cell: cellOf(pos) };
}
// shortest route on the walk grid, as straight runs; then walked run by run toward each run's end cell centre
function route(from, to) {
  const key = (i, j) => j * COLS + i, prev = new Map([[key(...from), null]]), q = [from];
  while (q.length) { const [i, j] = q.shift(); if (i === to[0] && j === to[1]) break;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const a = i + di, b = j + dj; if (!walkable(a, b) || prev.has(key(a, b))) continue; prev.set(key(a, b), [i, j]); q.push([a, b]); } }
  if (!prev.has(key(...to))) return null;
  const cells = []; for (let c = to; c; c = prev.get(key(...c))) cells.unshift(c);
  const runs = []; for (let k = 1; k < cells.length; k++) { const d = [cells[k][0] - cells[k - 1][0], cells[k][1] - cells[k - 1][1]];
    if (runs.length && runs.at(-1).d[0] === d[0] && runs.at(-1).d[1] === d[1]) runs.at(-1).to = cells[k]; else runs.push({ d, to: cells[k] }); }
  return runs;
}
// tap toward (tx, ty) until within 5 px on both axes (key-up overshoot otherwise drags the 16 px body into a side cell)
async function settle(tx, ty) {
  for (let n = 0; n < 12; n++) {
    const dx = tx - pos.x, dy = ty - pos.y;
    if (Math.abs(dx) <= 5 && Math.abs(dy) <= 5) return;
    const key = Math.abs(dx) > 5 ? (dx > 0 ? 'ArrowRight' : 'ArrowLeft') : (dy > 0 ? 'ArrowDown' : 'ArrowUp');
    await page.keyboard.down(key); await page.waitForTimeout(Math.min(120, 15 + 2 * Math.max(Math.abs(dx), Math.abs(dy)))); await page.keyboard.up(key);
    await page.waitForTimeout(250);
  }
}
async function goTo(to, label) {
  const from = cellOf(pos), runs = route(from, to);
  if (!runs) return { label, from, to, ok: false, why: 'no route on the grid' };
  await settle(from[0] * TILE + 16, from[1] * TILE + 16 - BODY_DY);
  for (const r of runs) {
    const tx = r.to[0] * TILE + 16, ty = r.to[1] * TILE + 16 - BODY_DY;
    const key = r.d[0] > 0 ? 'ArrowRight' : r.d[0] < 0 ? 'ArrowLeft' : r.d[1] > 0 ? 'ArrowDown' : 'ArrowUp';
    const done = r.d[0] > 0 ? (p) => p.x >= tx - 12 : r.d[0] < 0 ? (p) => p.x <= tx + 12 : r.d[1] > 0 ? (p) => p.y >= ty - 12 : (p) => p.y <= ty + 12;
    const h = await hold(key, done, 15000);
    if (h.why !== 'reached') return { label, from, to, ok: false, stuckAt: h.cell, at: h.at, run: r, why: h.why };
    await settle(tx, ty);
  }
  return { label, from, to, ok: cellOf(pos)[0] === to[0] && cellOf(pos)[1] === to[1], at: cellOf(pos), runs: runs.length };
}
const clipCells = async (cx0, cy0, cx1, cy1) => {
  const a = await toScreen(cx0 * TILE, cy0 * TILE), b = await toScreen(cx1 * TILE, cy1 * TILE);
  return { x: Math.max(0, Math.round(a.x)), y: Math.max(0, Math.round(a.y)), width: Math.round(b.x - a.x), height: Math.round(b.y - a.y) };
};
const raw = async (clip) => sharp(await page.screenshot({ clip })).removeAlpha().raw().toBuffer();
const meanDiff = (p, q) => { let s = 0; for (let i = 0; i < p.length; i++) s += Math.abs(p[i] - q[i]); return +(s / p.length).toFixed(3); };
const closeUp = async (name, r = 3) => { const me = await toScreen(pos.x, pos.y), z = (await toScreen(pos.x + TILE, pos.y)).x - me.x;
  await page.screenshot({ path: path.join(shots, name + '.png'), clip: { x: Math.max(0, Math.round(me.x - r * z)), y: Math.max(0, Math.round(me.y - (r + 0.5) * z)), width: Math.round(2 * r * z), height: Math.round(2 * r * z) } }); };

// ---- named entry (from island-demo) ---------------------------------------------------------------------------------
if (ONLY === 'entry') {
  const e = await enter(URL_ + '#from-island-demo');
  note('enter-from-island-demo', { ...e, spawn: pos, spawnCell: cellOf(pos), expected: [[35, 12], [36, 12], [35, 13], [36, 13]] });
  await shot('20-from-island-demo-entry');
  await browser.close(); process.exit(0);
}

// ---- 1. in: spawn on the plaza ------------------------------------------------------------------------------------------
const e = await enter(URL_);
const pz = LAYOUT.zones.plaza.cells, sc = cellOf(pos);
note('1-spawn', { ...e, spawn: pos, spawnCell: sc, inPlaza: sc[0] >= pz.col0 && sc[0] <= pz.col1 && sc[1] >= pz.row0 && sc[1] <= pz.row1 });
await shot('01-spawn-plaza');

// ---- 2. along the east path (plaza -> notice board pad -> the bend before the pier) -------------------------------------
note('2-walk-path', await goTo([28, 15], 'east path, past the notice board'));
await shot('02-on-east-path');

// ---- 3. collision: up into the mustard house from the path below it; then the sea south of the east pier -----------------
note('3a-goto-below-house', await goTo([28, 11], 'below the mustard house'));
{
  const h = await hold('ArrowUp', () => false, 6000), c = h.cell, nextRow = c[1] - 1;
  const house = LAYOUT.walkable.rows[nextRow][c[0]] === '0' ? 'a building/stage footprint in LAYOUT (land, not walkable)' : 'something else';
  note('3b-push-up-into-house', { ...h, blockedCell: [c[0], nextRow], blockedBy: house });
  await shot('03-house-collision');
}

// ---- 4. behind a tree: the leaf tree at world (11.2, 1.6) beside the east path, trunk cell (31, 16) blocked; the cell
// north of it, (31, 15), is walkable and its canopy is in the foreground layer -------------------------------------------
{
  const g = await goTo([31, 15], 'behind the tree at (11.2, 1.6)');
  note('4-behind-tree', { ...g, trunkCell: [31, 16], trunkBlocked: !walkable(31, 16), fgCoverOfBodyBox: fgCover(31 * TILE + 8, 15 * TILE - 8, 16, 24) });
  await shot('04-behind-tree'); await closeUp('04-behind-tree-close');
}

// ---- 5. the east pier: on the deck, then push south into the sea, then the exit ----------------------------------------
note('5a-onto-east-pier', await goTo([36, 13], 'east pier deck'));
{
  const covs = [[34, 13], [35, 13], [36, 13], [37, 13], [38, 13], [35, 12], [36, 12]].map(([i, j]) => ({ cell: [i, j], fgCoverOfBodyBox: fgCover(i * TILE + 8, j * TILE - 8, 16, 24) }));
  note('5b-pier-foreground', { covs });
  await shot('05-on-east-pier'); await closeUp('05-on-east-pier-close');
  const h = await hold('ArrowDown', () => false, 5000);
  note('5c-push-south-into-sea', { ...h, nextCellWalkableInLayout: LAYOUT.walkable.rows[h.cell[1] + 1][h.cell[0]] === '1' });
  await shot('06-sea-collision');
}

// ---- 6. animation: the flag, the fire and the boat against a still patch -------------------------------------------------
{
  const out = {};
  for (const [k, a] of bake.anim.entries()) {
    const clip = await clipCells(a.x, a.y, a.x + a.w, a.y + a.h);
    clip.width = Math.min(clip.width, 1280 - clip.x); clip.height = Math.min(clip.height, 800 - clip.y);
    if (clip.width < 32 || clip.height < 32) { out[`anim-${k}`] = { offscreen: clip }; continue; }
    const f = []; for (let n = 0; n < 8; n++) { f.push(await raw(clip)); await page.waitForTimeout(160); }
    out[`anim-${k}`] = { cells: [a.x, a.y, a.w, a.h], diffs: f.slice(1).map((x, n) => meanDiff(f[n], x)) };
    await page.screenshot({ path: path.join(shots, `07-anim-${k}-a.png`), clip });
    await page.waitForTimeout(a.frameMs * 2);
    await page.screenshot({ path: path.join(shots, `07-anim-${k}-b.png`), clip });
  }
  const still = await clipCells(30, 16, 33, 18); const s = []; for (let n = 0; n < 6; n++) { s.push(await raw(still)); await page.waitForTimeout(160); }
  out.still = { cells: [30, 16, 3, 2], diffs: s.slice(1).map((x, n) => meanDiff(s[n], x)) };
  note('6-animation', out);
}

// ---- 7. through the exit at the pier's end -----------------------------------------------------------------------------
{
  const before = page.url(); const t0 = Date.now(); posN = 0;
  await goTo([37, 13], 'pier end');
  await page.keyboard.down('ArrowRight'); await page.waitForTimeout(1500); await page.keyboard.up('ArrowRight');
  let url = page.url();
  for (let i = 0; i < 60 && url === before; i++) { await page.waitForTimeout(500); url = page.url(); }
  await page.waitForTimeout(9000);
  url = page.url();
  // island-demo has no position script: read the hero from the game's own scene when exposed, else from the screen
  const where = await page.evaluate(() => { try { const g = window.game || null; const s = g && g.scene && g.scene.getScenes(true)[0]; const p = s && s.CurrentPlayer; return p ? { x: Math.round(p.x), y: Math.round(p.y) } : null; } catch (e) { return String(e); } });
  note('7-exit-to-island-demo', { from: before, url, ms: Date.now() - t0, hero: where, heroCell: where && where.x ? [Math.floor(where.x / 32), Math.floor(where.y / 32)] : null, expectEntry1: [[22, 29], [23, 29]] });
  await shot('08-arrived-island-demo');
}

result.positionEvents = posN; result.consoleErrors = errors.slice(0, 8);
fs.writeFileSync(path.join(shots, 'verify.json'), JSON.stringify(result, null, 1));
await browser.close();

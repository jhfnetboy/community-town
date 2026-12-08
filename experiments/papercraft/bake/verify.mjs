#!/usr/bin/env node
// verify.mjs: open the uploaded map in a real WorkAdventure, headless, and check it.
//
//   node verify.mjs [--url https://.../~/paperbake/paper.wam] [--shots shots] [--grid out/walk.json]
//
// No camera, microphone or screen permission is granted. On the way in it only clicks buttons whose text is exactly
// Save / Continue / Next / Got it / Skip, closes the tutorial with Escape, then walks with held arrow keys.
// The player's position comes from track.js (the map's script), which prints it to the console.
// The route below is written for the example bake (40x30, out/walk.json): spawn on the path, walk in front of the
// swaying tree, behind it, then left into the pond.
import { chromium } from 'playwright';
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const URL_ = arg('url', 'https://often-priced-then-monster.trycloudflare.com/~/paperbake/paper.wam');
const shots = path.resolve(arg('shots', 'shots'));
fs.mkdirSync(shots, { recursive: true });
const TILE = 32, OK = ['Save', 'Continue', 'Next', 'Got it', 'Skip'];
const result = { url: URL_, steps: [] };
const note = (name, data) => { result.steps.push({ name, ...data }); console.log(name, JSON.stringify(data)); };

const browser = await chromium.launch({ headless: true, args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });   // permissions: none
const page = await ctx.newPage();
let pos = null, posN = 0;
const errors = [];
page.on('console', (m) => {
  const t = m.text();
  if (t.startsWith('PAPERBAKE_POS ')) { pos = JSON.parse(t.slice(14)); posN++; }
  else if (m.type() === 'error' && /paperbake|tileset|tmj|map/i.test(t)) errors.push(t.slice(0, 200));
});
const shot = async (name) => { await page.screenshot({ path: path.join(shots, name + '.png') }); };

// ---- in ---------------------------------------------------------------------------------------------------------------
const t0 = Date.now();
await page.goto(URL_, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('input[name=fname]', { timeout: 90000 });
const tName = Date.now() - t0;
await page.fill('input[name=fname]', 'Baker');
const clicked = [];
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
if (!pos) { await shot('99-no-position'); console.error('no position reported: is the map script (track.js) loaded?'); await browser.close(); process.exit(1); }
// the welcome tutorial opens a few seconds after the map: wait for it, close it with Escape (never by a click)
const tutorialUp = () => page.evaluate(() => [...document.querySelectorAll('button')].some((x) => x.offsetParent && /tutorial/i.test(x.innerText)));
let tutorial = 'never shown';
for (let i = 0; i < 40; i++) {
  if (await tutorialUp()) { await page.keyboard.press('Escape'); await page.waitForTimeout(700); tutorial = (await tutorialUp()) ? 'still open' : 'closed with Escape'; if (tutorial !== 'still open') break; }
  else if (tutorial !== 'never shown') break;
  await page.waitForTimeout(250);
}
const res = await page.evaluate(() => performance.getEntriesByType('resource').filter((e) => /paperbake/.test(e.name))
  .map((e) => ({ file: e.name.split('/').pop(), ms: Math.round(e.duration), bytes: e.transferSize || e.encodedBodySize })));
note('enter', { msToNameForm: tName, msNameFormToInGame: tIn - t0 - tName, clicked, tutorial, spawn: pos, spawnCell: [Math.floor(pos.x / TILE), Math.floor(pos.y / TILE)], mapFiles: res });

const toScreen = (x, y) => page.evaluate(([x, y]) => window.e2eHooks.gameToBrowserCoordinates({ x, y }), [x, y]);
// focus: click the canvas on the player's own feet, so a "walk to where I clicked" has nowhere to go
const me = await toScreen(pos.x, pos.y);
await page.mouse.click(me.x, me.y);
await page.waitForTimeout(600);
await shot('01-spawn');

// hold a key until the test passes, the player stops making progress, or the time runs out
async function hold(key, done, maxMs = 12000) {
  const start = Date.now(); let last = { ...pos }, lastMove = Date.now(), why = 'timeout';
  await page.keyboard.down(key);
  while (Date.now() - start < maxMs) {
    await page.waitForTimeout(30);
    if (done(pos)) { why = 'reached'; break; }
    if (Math.abs(pos.x - last.x) + Math.abs(pos.y - last.y) > 0.5) { last = { ...pos }; lastMove = Date.now(); }
    else if (Date.now() - lastMove > 900) { why = 'blocked'; break; }
  }
  await page.keyboard.up(key);
  await page.waitForTimeout(350);
  return { why, ms: Date.now() - start, at: { x: Math.round(pos.x), y: Math.round(pos.y) }, cell: [Math.floor(pos.x / TILE), Math.floor(pos.y / TILE)] };
}
const clipOf = async (cx0, cy0, cx1, cy1) => {
  const a = await toScreen(cx0 * TILE, cy0 * TILE), b = await toScreen(cx1 * TILE, cy1 * TILE);
  return { x: Math.max(0, Math.round(a.x)), y: Math.max(0, Math.round(a.y)), width: Math.round(b.x - a.x), height: Math.round(b.y - a.y) };
};
const raw = async (clip) => sharp(await page.screenshot({ clip })).removeAlpha().raw().toBuffer();
const meanDiff = (p, q) => { let s = 0; for (let i = 0; i < p.length; i++) s += Math.abs(p[i] - q[i]); return +(s / p.length).toFixed(3); };

// ---- 1. walking: left along the path row, to just right of the tree, in front of it -------------------------------------
const spawn = { ...pos };
const a = await hold('ArrowLeft', (p) => p.x <= 22.5 * TILE);
note('walk-left', { from: [Math.round(spawn.x), Math.round(spawn.y)], ...a, movedPx: Math.round(spawn.x - pos.x) });
await shot('02-in-front-of-tree');

// ---- 2. the animated tiles: the tree patch against a patch with nothing animated in it -----------------------------------
{
  const tree = await clipOf(19, 17, 25, 24), still = await clipOf(26, 13, 31, 19);
  const t = [], s = [];
  for (let k = 0; k < 10; k++) { t.push(await raw(tree)); s.push(await raw(still)); if (k < 9) await page.waitForTimeout(170); }
  await page.screenshot({ path: path.join(shots, '03-anim-a.png'), clip: tree });
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(shots, '03-anim-b.png'), clip: tree });
  note('animation', { treeClip: tree, treeDiffs: t.slice(1).map((f, k) => meanDiff(t[k], f)), stillDiffs: s.slice(1).map((f, k) => meanDiff(s[k], f)) });
}

// ---- 3. behind the tree: up three rows, into the canopy's rows ---------------------------------------------------------
const b = await hold('ArrowUp', (p) => p.y <= 22.6 * TILE);
note('walk-up-behind-tree', b);
await shot('04-behind-tree');
{ // how much of the 32x32 character box is covered: compare the box now with the same box of the baked picture
  const me2 = await toScreen(pos.x, pos.y), z = (await toScreen(pos.x + TILE, pos.y)).x - me2.x;   // screen px per tile
  await page.screenshot({ path: path.join(shots, '04-behind-tree-close.png'), clip: { x: Math.round(me2.x - 3 * z), y: Math.round(me2.y - 3.5 * z), width: Math.round(6 * z), height: Math.round(6 * z) } });
  result.zoom = +(z / TILE).toFixed(3);
}

// ---- 4. collision: left along this row until the pond stops him ----------------------------------------------------------
const before = { ...pos };
const c = await hold('ArrowLeft', (p) => p.x <= 12 * TILE, 9000);
{ // what the grid says: the first blocked cell to his left in the rows his body touches (taken as 16 x 16 px round
  // his position: offBy 0 below is what confirms it); he stops with that body against the cell's right side
  const G = JSON.parse(fs.readFileSync(arg('grid', 'out/walk.json'), 'utf8'));
  const rowsHit = [...new Set([Math.floor((before.y - 8) / TILE), Math.floor((before.y + 7) / TILE)])];
  let col = -1;
  for (const r of rowsHit) { let k = Math.floor(before.x / TILE); while (k >= 0 && G.grid[r][k] !== '#') k--; col = Math.max(col, k); }
  const expectX = (col + 1) * TILE + 8;
  note('walk-left-into-pond', { from: [Math.round(before.x), Math.round(before.y)], ...c, rowsHit, firstBlockedCol: col, expectX, offBy: c.at.x - expectX });
}
await shot('05-pond-collision');
// and keep pushing: still there?
const c2 = await hold('ArrowLeft', (p) => p.x <= 12 * TILE, 2500);
note('push-again', c2);

// ---- 5. back down in front, then an overview zoomed out ---------------------------------------------------------------
const d = await hold('ArrowDown', (p) => p.y >= 26.4 * TILE);
note('walk-down', d);
await shot('06-below-pond');
await page.mouse.move(640, 400);
for (let k = 0; k < 6; k++) { await page.mouse.wheel(0, 400); await page.waitForTimeout(150); }
await page.waitForTimeout(800);
await shot('07-zoomed-out');

result.positionEvents = posN; result.consoleErrors = errors.slice(0, 5);
fs.writeFileSync(path.join(shots, 'verify.json'), JSON.stringify(result, null, 1));
await browser.close();

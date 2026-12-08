#!/usr/bin/env node
// make-grid.mjs: the walk grid for the baked island (the --grid input of make-map.mjs).
//
//   node make-grid.mjs [--url http://127.0.0.1:8766/index.html] [--out out/walk.json]
//
// Start from island/LAYOUT.json (land + piers, minus the houses' and the stage's footprints), then block the cells under
// every standing piece of the settled scene: for each mesh whose top reaches BLOCK_TOP (1.73, the foreground height) or
// that stands on the ground (bottom < 0.3) and is at least LOW_TOP (1.0) tall, the cells its lowest vertices touch.
// That catches trees, palms, signs, the notice board, lamps, the flag, the fire, the hills, the gate posts and the open
// sign on the east pier, but not the low pier posts or flowers. 'S' = the plaza centre (start).
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const url = arg('url', 'http://127.0.0.1:8766/index.html');
const out = path.resolve(arg('out', 'out/walk.json'));
const here = path.dirname(new URL(import.meta.url).pathname);
const LAYOUT = JSON.parse(fs.readFileSync(path.join(here, '../island/LAYOUT.json'), 'utf8'));
const { cols, rows, world } = LAYOUT.area;
const BLOCK_TOP = Math.tan(60 * Math.PI / 180), LOW_TOP = 1.0;

const browser = await chromium.launch({ headless: true, args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction(() => window.__papercraft && window.__papercraft.ready, null, { timeout: 180000 });
const solids = await page.evaluate(({ x0, z0, cols, rows, BLOCK_TOP, LOW_TOP }) => {
  const P = window.__papercraft; P.restart(); P.step(8, 60);
  const { scene } = P; scene.updateMatrixWorld(true);
  const res = [];
  for (const c of scene.children) {
    if (c.name === 'life' || c.isLight || c.isCamera) continue;
    c.traverse((o) => {
      if (!o.isMesh || o.isInstancedMesh || !o.geometry || !o.geometry.attributes.position) return;
      const pa = o.geometry.attributes.position, e = o.matrixWorld.elements, pts = [];
      let top = -1e9, bottom = 1e9;
      for (let i = 0; i < pa.count; i++) {
        const x = pa.getX(i), y = pa.getY(i), z = pa.getZ(i);
        const wx = e[0] * x + e[4] * y + e[8] * z + e[12], wy = e[1] * x + e[5] * y + e[9] * z + e[13], wz = e[2] * x + e[6] * y + e[10] * z + e[14];
        pts.push([wx, wy, wz]); top = Math.max(top, wy); bottom = Math.min(bottom, wy);
      }
      if (!(top >= BLOCK_TOP || (bottom < 0.3 && top >= LOW_TOP))) return;
      const cells = new Set();
      for (const [wx, wy, wz] of pts) if (wy < bottom + 0.3) {
        const i = Math.floor(wx - x0), j = Math.floor(wz - z0);
        if (i >= 0 && j >= 0 && i < cols && j < rows) cells.add(j * cols + i);
      }
      if (cells.size) res.push({ top: +top.toFixed(2), bottom: +bottom.toFixed(2), root: [+c.position.x.toFixed(2), +c.position.z.toFixed(2)], cells: [...cells] });
    });
  }
  return res;
}, { x0: world.x0, z0: world.z0, cols, rows, BLOCK_TOP, LOW_TOP });
await browser.close();

const grid = LAYOUT.walkable.rows.map((r) => r.split('').map((ch) => (ch === '1' ? '.' : '#')));
const blockedBy = {};
for (const s of solids) for (const k of s.cells) {
  const i = k % cols, j = Math.floor(k / cols);
  if (grid[j][i] === '.') { grid[j][i] = '#'; blockedBy[`${i},${j}`] = s; }
}
// start: the plaza's centre (the sun medallion at world (0, 1) -> cell 20, 16), and its west neighbour
const pz = LAYOUT.zones.plaza.cells, sc = [Math.floor((pz.col0 + pz.col1 + 1) / 2), Math.floor((pz.row0 + pz.row1 + 1) / 2)];
for (const [i, j] of [sc, [sc[0] - 1, sc[1]]]) { if (grid[j][i] !== '.') throw new Error(`start cell ${i},${j} is blocked`); grid[j][i] = 'S'; }
fs.mkdirSync(path.dirname(out), { recursive: true });
const rowsOut = grid.map((r) => r.join(''));
fs.writeFileSync(out, JSON.stringify({ cols, rows, legend: { '.': 'walkable', '#': 'blocked', S: 'start (walkable)' },
  source: 'island/LAYOUT.json walkable, minus the cells under standing pieces (make-grid.mjs)', grid: rowsOut }, null, 1));
fs.writeFileSync(out.replace(/\.json$/, '.solids.json'), JSON.stringify({ blockedBy }, null, 0));
console.log(rowsOut.map((r, j) => String(j).padStart(2) + ' ' + r).join('\n'));
console.log(JSON.stringify({ out, start: sc, extraBlocked: Object.keys(blockedBy).length, walkable: rowsOut.join('').replace(/#/g, '').length }));

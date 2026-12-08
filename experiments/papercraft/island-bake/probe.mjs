#!/usr/bin/env node
// probe.mjs: open the island page, report console errors, build time, and the top heights of the scene's pieces
// (anything standing on the ground whose top reaches the foreground threshold), so the walk grid can block them.
//   node probe.mjs [--url http://127.0.0.1:8766/index.html] [--out probe.json] [--shot file.png]
import { chromium } from 'playwright';
import fs from 'node:fs';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const url = arg('url', 'http://127.0.0.1:8766/index.html');
const browser = await chromium.launch({ headless: true, args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const logs = [];
page.on('pageerror', (e) => logs.push('pageerror: ' + String(e)));
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') logs.push(`${m.type()}: ${m.text().slice(0, 300)}`); });
const t0 = Date.now();
await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction(() => window.__papercraft && window.__papercraft.ready, null, { timeout: 180000 });
const readyMs = Date.now() - t0;
const info = await page.evaluate(() => {
  const P = window.__papercraft; P.restart(); P.step(8, 60);
  const { scene } = P; scene.updateMatrixWorld(true);
  const B = scene.children[0].constructor; // unused
  const out = [];
  for (const c of scene.children) {
    if (c.name === 'life' || c.isLight || c.isCamera) continue;
    let maxY = -1e9, minY = 1e9, n = 0; const v = { x: 0, y: 0, z: 0 };
    c.traverse((o) => { if (!o.isMesh || !o.geometry) return; o.geometry.computeBoundingBox(); const bb = o.geometry.boundingBox;
      for (const x of [bb.min.x, bb.max.x]) for (const y of [bb.min.y, bb.max.y]) for (const z of [bb.min.z, bb.max.z]) {
        const e = o.matrixWorld.elements, wy = e[1] * x + e[5] * y + e[9] * z + e[13]; maxY = Math.max(maxY, wy); minY = Math.min(minY, wy); n++; } });
    if (!n) continue;
    out.push({ type: c.type, name: c.name, x: +c.position.x.toFixed(2), z: +c.position.z.toFixed(2), top: +maxY.toFixed(2), bottom: +minY.toFixed(2) });
  }
  return { island: window.__island, pieces: out };
});
if (arg('shot')) await page.screenshot({ path: arg('shot') });
fs.writeFileSync(arg('out', 'probe.json'), JSON.stringify({ url, readyMs, logs, ...info }, null, 1));
console.log(JSON.stringify({ readyMs, logs, island: info.island, pieces: info.pieces.length }, null, 1));
await browser.close();

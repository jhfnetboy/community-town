// Headless screenshots of the island on the harness's fixed clock (restart(); step(T)), so every frame repeats.
//   node tools/shoot.mjs                      -> the five deliverable shots into shots/
//   node tools/shoot.mjs --out DIR --root DIR --size 1600x900 name=URLPATH@T[@look:x,z,dist,y][@size:WxH][@fold] ...
// Starts its own static server on 127.0.0.1 (random port), no camera / microphone permissions are granted.
// three.js comes from the CDN named in index.html, so this needs network access.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); if (i < 0) return d; const v = args[i + 1]; args.splice(i, 2); return v; };
const ROOT = path.resolve(opt('--root', path.join(HERE, '..')));
const OUT = path.resolve(opt('--out', path.join(HERE, '..', 'shots')));
const SIZE = opt('--size', '1600x900').split('x').map(Number);
const GL = opt('--gl', process.platform === 'darwin' ? '--use-angle=metal' : '');   // extra chromium flags, comma separated (e.g. --use-angle=metal)
const DEFAULT = [
  'popup=/index.html?capture@0.8',
  'default=/index.html?capture@9',
  'top=/index.html?capture&view=top@9@size:1600x1200',
  'detail-1=/index.html?capture@9@look:-6.5,-3.6,21,1.2',
  'detail-2=/index.html?capture@9@look:9,5,22,1.2',
];
const shots = (args.length ? args : DEFAULT).map((s) => {
  const [name, rest] = [s.slice(0, s.indexOf('=')), s.slice(s.indexOf('=') + 1)];
  const [url, t, ...extra] = rest.split('@');
  const o = { name, url, t: Number(t ?? 9), look: null, size: SIZE };
  for (const e of extra) { if (e === 'fold') o.fold = true; if (e.startsWith('look:')) o.look = e.slice(5).split(',').map(Number); if (e.startsWith('size:')) o.size = e.slice(5).split('x').map(Number); }
  return o;
});

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.css': 'text/css' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const f = path.join(ROOT, p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ headless: true, args: ['--ignore-gpu-blocklist', '--enable-webgl', ...(GL ? GL.split(',') : [])] });
let bad = 0;
for (const s of shots) {
  const ctx = await browser.newContext({ viewport: { width: s.size[0], height: s.size[1] }, deviceScaleFactor: 1, permissions: [] });
  const page = await ctx.newPage();
  const errors = [], warns = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); else if (m.type() === 'warning') warns.push(m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('requestfailed', (r) => errors.push('requestfailed: ' + r.url()));
  const t0 = Date.now();
  await page.goto(base + s.url, { waitUntil: 'load' });
  try { await page.waitForFunction(() => window.__papercraft && window.__papercraft.ready, null, { timeout: 120000 }); }
  catch (e) { errors.push('never became ready: ' + e.message.split('\n')[0]); }
  const info = await page.evaluate(async ({ t, look, fold }) => {
    const pc = window.__papercraft; if (!pc) return null;
    // live fps first (the free-running loop), then the deterministic frame
    const fps = await new Promise((res) => { let n = 0; const t0 = performance.now(); const f = () => { n++; if (performance.now() - t0 > 1500) res(n / ((performance.now() - t0) / 1000)); else requestAnimationFrame(f); }; requestAnimationFrame(f); });
    pc.restart(); pc.step(t);
    if (fold) { pc.setOpen(false); pc.step(4); }   // @fold: everything folded flat again (the printed cards lying on the page)
    if (look) { pc.look(...look); pc.step(1 / 60); }
    const gl = pc.post.renderer.getContext(), dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const info = pc.post.renderer.info;
    return { fps: +fps.toFixed(1), buildMs: pc.buildMs, pieces: pc.pieces, cards: pc.cards ? pc.cards() : null, calls: info.render.calls, tris: info.render.triangles,
      gpu: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : 'n/a' };
  }, { t: s.t, look: s.look, fold: !!s.fold });
  await page.waitForTimeout(150);
  const file = path.join(OUT, s.name + '.png');
  await page.screenshot({ path: file });
  console.log(`${s.name}: ${file}  (${Date.now() - t0} ms)  ${JSON.stringify(info)}`);
  for (const w of warns) console.log('  warn: ' + w.slice(0, 300));
  for (const e of errors) { bad++; console.log('  ERROR: ' + e.slice(0, 400)); }
  await ctx.close();
}
await browser.close(); server.close();
console.log(bad ? `${bad} console error(s)` : 'console: no errors');
process.exit(bad ? 1 : 0);

#!/usr/bin/env node
// bake.mjs: render a papercraft (Three.js, upstream popup-3d harness) page into flat 2D layers for a tile map.
//
//   node bake.mjs --url http://127.0.0.1:8947/templates/popup-3d/index.html --grid 40x30 --origin=-18,-23.5 --out out
//
// Options
//   --url <page>         page that exposes window.__papercraft (the upstream harness hook). Serve it over http first.
//   --grid <WxH>         map size in cells (required)
//   --tile <px>          pixels per cell (default 32)
//   --origin <x,z>       world position of the map's top-left corner (default: centred on 0,0)
//   --upc <units>        world units per cell (default 1)
//   --pitch <deg>        camera elevation: 90 = straight down (standing cards vanish edge-on), 45 = heights drawn 1:1,
//                        60 = heights at 0.58, more ground left visible (default 60).
//                        The picture is stretched vertically by 1/sin(pitch), so a ground cell is ALWAYS tile x tile px
//                        and a height of y units is drawn y * cot(pitch) cells tall.
//   --ss <n>             supersampling (default 2): renders n times bigger, then downsamples
//   --settle <sec>       fixed-clock seconds to run before the still (default 8: every card has risen)
//   --fg-height <units>  everything whose visible surface is at or above this height goes to the foreground layer
//                        (default: 1 cell's worth of height on screen = tan(pitch) * upc, the height of a Woka)
//   --hide <a,b>         names of scene objects to hide (default "life": particles and cloud shadows)
//   --keep-hero          do not hide the scene's own 3D hero
//   --anim <x,y,w,h[,frames,period][;...]>  cell rectangles to bake as animation strips, ';'-separated (island-bake
//                        change: several patches, each with its own frame count and loop length; each patch restarts the
//                        fixed clock and settles again, so its first frame is exactly the still in base.png)
//   --frames <n>         default frames in a loop (default 6)   --period <sec> default loop length (default 1.6667)
//   --out <dir>          output folder (default out)
//
// Writes base.png (everything), fg.png (transparent except the tall parts), walk.json (the scene's own walk field as a
// grid, when the harness has one), anim.png / anim-fg.png (frames side by side) and bake.json (the parameters used).
//
// How: the page keeps its own renderer, light and grade. This script only (1) swaps in a camera that is, in effect,
// orthographic (a perspective camera 6000 units away, so the harness's depth maths keeps working), (2) turns off the
// lens effects that depend on screen position (depth of field, vignette, falloff, grain, chroma, haze), (3) recentres
// the shadow map on the map, and (4) renders a second pass with an override material that writes "is this surface
// above fg-height" to make the foreground mask. Nothing in the page's files is modified.
import { chromium } from 'playwright';
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';

function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    let k = argv[i];
    if (!k.startsWith('--')) throw new Error(`unexpected argument: ${k}`);
    k = k.slice(2);
    if (k.includes('=')) { const j = k.indexOf('='); a[k.slice(0, j)] = k.slice(j + 1); continue; }
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) a[k] = true; else { a[k] = v; i++; }
  }
  return a;
}
const nums = (s, n, what) => {
  const p = String(s).split(/[x,]/).map(Number);
  if (p.length !== n || p.some((v) => !Number.isFinite(v))) throw new Error(`--${what}: expected ${n} numbers, got "${s}"`);
  return p;
};

const A = parseArgs(process.argv.slice(2));
if (!A.url || !A.grid) { console.error('usage: node bake.mjs --url <page> --grid <WxH> [--origin=x,z] [--out dir]  (see the header of this file)'); process.exit(2); }
const [cols, rows] = nums(A.grid, 2, 'grid');
const tile = Number(A.tile ?? 32), upc = Number(A.upc ?? 1), pitch = Number(A.pitch ?? 60), ss = Number(A.ss ?? 2);
const settle = Number(A.settle ?? 8), frames = Number(A.frames ?? 6), period = Number(A.period ?? 1 / 0.6);
const [x0, z0] = A.origin ? nums(A.origin, 2, 'origin') : [-cols * upc / 2, -rows * upc / 2];
const fgHeight = Number(A['fg-height'] ?? (pitch >= 89.9 ? 1 : Math.tan(pitch * Math.PI / 180) * upc));
const hide = String(A.hide ?? 'life').split(',').filter(Boolean);
const anims = A.anim ? String(A.anim).split(';').filter(Boolean).map((t) => { const p = t.split(',').map(Number);
  if (!(p.length === 4 || p.length === 6) || p.some((v) => !Number.isFinite(v))) throw new Error(`--anim: expected x,y,w,h[,frames,period], got "${t}"`);
  return { x: p[0], y: p[1], w: p[2], h: p[3], frames: p[4] ?? frames, period: p[5] ?? period }; }) : [];
const outDir = path.resolve(String(A.out ?? 'out'));
const W = cols * tile, H = rows * tile;
for (const an of anims) if (an.x < 0 || an.y < 0 || an.x + an.w > cols || an.y + an.h > rows) throw new Error('--anim: a rectangle leaves the grid');
fs.mkdirSync(outDir, { recursive: true });

const url = new URL(A.url);
for (const [k, v] of [['capture', ''], ['roam', ''], ['size', `${W}x${H}`], ['ss', String(ss)], ['res', String(Math.min(2.5, ss))]]) url.searchParams.set(k, v);

const T0 = Date.now();
const browser = await chromium.launch({ headless: true, args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal'] });
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.error(`[page ${m.type()}] ${m.text().slice(0, 300)}`); });
await page.goto(url.toString(), { waitUntil: 'load' });
await page.waitForFunction(() => window.__papercraft && window.__papercraft.ready, null, { timeout: 180000 });

// ---- in the page: camera, lens, shadow box, hiding ------------------------------------------------------------------
const info = await page.evaluate((cfg) => {
  const P = window.__papercraft, { scene, post } = P, renderer = post.renderer;
  const Persp = P.camera.constructor, Shader = post.grade.constructor;
  P.restart(); P.step(cfg.settle, 60);                       // fixed clock: every run gives the same picture
  const hidden = [];
  scene.traverse((o) => { if (o.name && cfg.hide.includes(o.name)) { o.visible = false; hidden.push(o.name); } });
  if (P.hasHero && !cfg.keepHero) for (const c of scene.children)
    if (c.type === 'Group' && Math.abs(c.position.x - P.heroPos.x) < 1e-4 && Math.abs(c.position.z - P.heroPos.z) < 1e-4) { c.visible = false; hidden.push('hero'); }
  // the camera: far away with a tiny field of view, i.e. parallel rays. A frustum Wx wide and Wz*sin(pitch) tall is
  // drawn into cols x rows cells, which stretches the ground back to square cells.
  const Wx = cfg.cols * cfg.upc, Wz = cfg.rows * cfg.upc, cx = cfg.x0 + Wx / 2, cz = cfg.z0 + Wz / 2;
  const th = cfg.pitch * Math.PI / 180, D = 6000, R = 400, hh = Wz * Math.sin(th) / 2;
  const cam = new Persp(1, 1, 1, 10);
  cam.position.set(cx, D * Math.sin(th), cz + D * Math.cos(th));
  if (cfg.pitch >= 89.9) cam.up.set(0, 0, -1);
  cam.lookAt(cx, 0, cz);
  cam.fov = 2 * Math.atan(hh / D) * 180 / Math.PI; cam.aspect = Wx / (2 * hh); cam.near = D - R; cam.far = D + R;
  cam.updateProjectionMatrix(); cam.updateMatrixWorld();
  post.camera = cam;
  Object.assign(post.o, { maxBlur: 0, falloff: 0, falloffTint: 0, vignette: 0, grain: 0, chroma: 0, hazeAmount: 0 });
  post.apply();
  // the key light's shadow box: centred on the map and big enough for it
  const need = Math.hypot(Wx, Wz) / 2 + 12;
  for (const L of scene.children) {
    if (!L.isDirectionalLight) continue;
    const off = L.position.clone().sub(L.target.position);
    L.target.position.set(cx, 0, cz); L.position.copy(L.target.position).add(off); L.target.updateMatrixWorld();
    if (L.castShadow && L.shadow.camera.right < need) {
      const c = L.shadow.camera; c.left = -need; c.right = need; c.top = need; c.bottom = -need; c.updateProjectionMatrix();
    }
  }
  const mask = new Shader({
    uniforms: { uH: { value: cfg.fgHeight } }, side: 2,
    vertexShader: 'varying float vY; void main() { vec4 w = vec4( position, 1.0 );\n#ifdef USE_INSTANCING\n w = instanceMatrix * w;\n#endif\n w = modelMatrix * w; vY = w.y; gl_Position = projectionMatrix * viewMatrix * w; }',
    fragmentShader: 'uniform float uH; varying float vY; void main() { gl_FragColor = vec4( vec3( step( uH, vY ) ), 1.0 ); }',
  });
  const black = new scene.background.constructor(0);
  const canvas = renderer.domElement;
  window.__bake = {
    full() { post.render(P.time); return canvas.toDataURL('image/png'); },
    mask() {
      const bg = scene.background; scene.background = black; scene.overrideMaterial = mask;
      renderer.setRenderTarget(null); renderer.render(scene, cam);
      const url = canvas.toDataURL('image/png');
      scene.overrideMaterial = null; scene.background = bg;
      return url;
    },
    advance(sec) { P.step(sec, 60); },
    resettle() { P.restart(); P.step(cfg.settle, 60); },
  };
  // the scene's own walk field, sampled per cell (5 points: the centre and four quarter points)
  let walk = null;
  if (P.walk && typeof P.walk.surface === 'function') {
    walk = [];
    const ok = (x, z) => { const s = P.walk.surface(x, z); return !!s && s.y < 10; };
    for (let j = 0; j < cfg.rows; j++) {
      let row = '';
      for (let i = 0; i < cfg.cols; i++) {
        const x = cfg.x0 + (i + 0.5) * cfg.upc, z = cfg.z0 + (j + 0.5) * cfg.upc, q = cfg.upc / 4;
        const n = [[0, 0], [-q, -q], [q, -q], [-q, q], [q, q]].filter(([dx, dz]) => ok(x + dx, z + dz)).length;
        row += n >= 4 ? '.' : '#';
      }
      walk.push(row);
    }
  }
  const gl = renderer.getContext(), dbg = gl.getExtension('WEBGL_debug_renderer_info');
  return { walk, hidden: [...new Set(hidden)], pieces: P.pieces, buildMs: P.buildMs, time: P.time,
    hero: P.hasHero ? [P.heroPos.x, P.heroPos.z] : null, canvas: [canvas.width, canvas.height],
    gpu: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : 'unknown' };
}, { cols, rows, upc, x0, z0, pitch, settle, hide, keepHero: !!A['keep-hero'], fgHeight });

if (info.canvas[0] !== W * ss || info.canvas[1] !== H * ss) console.error(`warning: the page's canvas is ${info.canvas.join('x')}, expected ${W * ss}x${H * ss} (does the page honour ?size= and ?ss=?)`);

// ---- back in node: downsample, split, write -----------------------------------------------------------------------------
const decode = (dataUrl) => Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
const down = (buf, ch) => {
  let s = sharp(buf).removeAlpha().resize(W, H, { kernel: 'lanczos3', fit: 'fill' });
  if (ch === 1) s = s.extractChannel(0);
  return s.raw().toBuffer();
};
async function shot() {     // -> { rgb: W*H*3, a: W*H } at map resolution
  const rgb = await down(decode(await page.evaluate(() => window.__bake.full())), 3);
  const a = await down(decode(await page.evaluate(() => window.__bake.mask())), 1);
  return { rgb, a };
}
const rgbaOf = ({ rgb, a }) => {   // the foreground: the same colours, visible only where the mask says "tall"
  const out = Buffer.alloc(W * H * 4);
  for (let i = 0; i < W * H; i++) { const al = a[i] < 8 ? 0 : a[i]; if (!al) continue; out[i * 4] = rgb[i * 3]; out[i * 4 + 1] = rgb[i * 3 + 1]; out[i * 4 + 2] = rgb[i * 3 + 2]; out[i * 4 + 3] = al; }
  return out;
};
const png = { compressionLevel: 9, effort: 10 };
const first = await shot();
await sharp(first.rgb, { raw: { width: W, height: H, channels: 3 } }).png(png).toFile(path.join(outDir, 'base.png'));
await sharp(rgbaOf(first), { raw: { width: W, height: H, channels: 4 } }).png(png).toFile(path.join(outDir, 'fg.png'));

const animMeta = [];
for (const [n, an] of anims.entries()) {
  const { x: ax, y: ay, w: aw, h: ah, frames: fr, period: per } = an, box = { left: ax * tile, top: ay * tile, width: aw * tile, height: ah * tile };
  const crop = (raw, ch) => sharp(raw, { raw: { width: W, height: H, channels: ch } }).extract(box).png().toBuffer();
  const strips = { base: [], fg: [] };
  let prev = null, stepDiff = 0, k0 = null;
  const diff = (p, q) => { let s = 0, n = 0; for (let y = box.top; y < box.top + box.height; y++) for (let x = box.left; x < box.left + box.width; x++) { const i = (y * W + x) * 3; s += Math.abs(p.rgb[i] - q.rgb[i]) + Math.abs(p.rgb[i + 1] - q.rgb[i + 1]) + Math.abs(p.rgb[i + 2] - q.rgb[i + 2]); n += 3; } return s / n; };
  if (n > 0) await page.evaluate(() => window.__bake.resettle());
  for (let k = 0; k < fr; k++) {
    if (k > 0) await page.evaluate((s) => window.__bake.advance(s), per / fr);
    const f = k === 0 && n === 0 ? first : await shot();
    if (k === 0) { k0 = f; animMeta.push({ x: ax, y: ay, w: aw, h: ah, frames: fr, period: per, frameMs: Math.round(per * 1000 / fr), firstVsBase: +diff(f, first).toFixed(3) }); }
    else stepDiff += diff(prev, f) / (fr - 1);
    strips.base.push(await crop(f.rgb, 3)); strips.fg.push(await crop(rgbaOf(f), 4));
    prev = f;
  }
  Object.assign(animMeta[n], { file: `anim-${n}.png`, fgFile: `anim-fg-${n}.png`, meanStepDiff: +stepDiff.toFixed(3), loopSeamDiff: +diff(prev, k0).toFixed(3) });
  for (const [name, list] of Object.entries(strips)) {
    await sharp({ create: { width: box.width * fr, height: box.height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite(list.map((input, k) => ({ input, left: k * box.width, top: 0 }))).png(png).toFile(path.join(outDir, name === 'base' ? `anim-${n}.png` : `anim-fg-${n}.png`));
  }
}
await browser.close();

if (info.walk) {
  const rowsOut = info.walk.slice();
  let start = null;
  if (info.hero) { const i = Math.floor((info.hero[0] - x0) / upc), j = Math.floor((info.hero[1] - z0) / upc); if (i >= 0 && j >= 0 && i < cols && j < rows) start = [i, j]; }
  if (start) rowsOut[start[1]] = rowsOut[start[1]].slice(0, start[0]) + 'S' + rowsOut[start[1]].slice(start[0] + 1);
  fs.writeFileSync(path.join(outDir, 'walk.json'), JSON.stringify({ cols, rows, legend: { '.': 'walkable', '#': 'blocked', S: 'start (walkable)' }, source: 'harness walk field', grid: rowsOut }, null, 1));
}
const meta = { url: A.url, cols, rows, tile, upc, origin: [x0, z0], pitch, ss, settle, fgHeight, hidden: info.hidden, anim: animMeta,
  pieces: info.pieces, buildMs: info.buildMs, gpu: info.gpu, bakeMs: Date.now() - T0,
  bytes: Object.fromEntries(fs.readdirSync(outDir).filter((f) => f.endsWith('.png')).map((f) => [f, fs.statSync(path.join(outDir, f)).size])) };
fs.writeFileSync(path.join(outDir, 'bake.json'), JSON.stringify(meta, null, 1));
console.log(JSON.stringify(meta, null, 1));
if (pageErrors.length) { console.error('page errors:\n' + pageErrors.join('\n')); process.exit(1); }

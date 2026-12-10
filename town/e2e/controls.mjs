#!/usr/bin/env node
// 操作控件端到端测试：缩放按钮、手机双指缩放、地块提示冒在自己头顶。
//   node e2e/controls.mjs [--base http://127.0.0.1:8787] [--shots <目录>]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const here = path.dirname(new URL(import.meta.url).pathname);
const require = createRequire(path.join(here, '../../experiments/papercraft/island-bake/package.json'));
const { chromium } = require('playwright');

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const BASE = arg('base', 'http://127.0.0.1:8787');
const shots = path.resolve(arg('shots', path.join(here, 'shots')));
fs.mkdirSync(shots, { recursive: true });
const results = [];
const check = (name, ok, info = '') => { results.push({ name, ok }); console.log(`${ok ? '✅' : '❌'} ${name}${info ? '  ' + info : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function session(name, skin) {
  const r = await fetch(`${BASE}/api/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, skin }) });
  return r.json();
}
const browser = await chromium.launch({ headless: true });
async function open(ctxOpts) {
  const s = await session('控件' + (Date.now() % 1000), 'a');
  const ctx = await browser.newContext({ permissions: [], ...ctxOpts });
  await ctx.addInitScript((v) => { localStorage.setItem('ct.session', v); localStorage.setItem('ct.view', '2d'); if (!localStorage.getItem('ct.lang')) localStorage.setItem('ct.lang', 'zh'); }, JSON.stringify({ token: s.token, user: s.user })); // 这个测试测 2D 画面：先选 2D（小城镇默认 3D）
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${BASE}/t/little-town`);
  await page.waitForFunction(() => window.__town?.state?.(), null, { timeout: 60000 });
  await sleep(800);
  return { page, ctx, errors };
}
const st = (page) => page.evaluate(() => window.__town.state());

// ── 电脑：缩放按钮 ──
const D = await open({ viewport: { width: 1200, height: 800 } });
const z0 = (await st(D.page)).zoom;
await D.page.getByRole('button', { name: '放大' }).click(); await sleep(200);
const z1 = (await st(D.page)).zoom;
await D.page.getByRole('button', { name: '缩小' }).click(); await D.page.getByRole('button', { name: '缩小' }).click(); await sleep(200);
const z2 = (await st(D.page)).zoom;
check('放大按钮', z1 > z0, `${z0} → ${z1}`);
check('缩小按钮', z2 < z1, `${z1} → ${z2}`);
// 点过缩放按钮后按空格，不能再触发一次缩放（按钮不能留着焦点）
const zs0 = (await st(D.page)).zoom;
await D.page.getByRole('button', { name: '放大' }).click(); await sleep(150);
const zs1 = (await st(D.page)).zoom;
const nearPlotD = await D.page.evaluate(() => { const e = document.querySelector('.hint'); return !!e && !e.classList.contains('hide'); });
if (!nearPlotD) for (let i = 0; i < 2; i++) { await D.page.keyboard.press('Space'); await sleep(150); } // 站在地块旁时空格会认领真实的地，不按
else check('（站在地块旁）缩放按钮没有留着焦点', await D.page.evaluate(() => !document.activeElement?.classList.contains('zbtn')));
const zs2 = (await st(D.page)).zoom;
check('点放大后按空格不会再缩放', zs1 > zs0 && zs2 === zs1, `${zs0} → ${zs1} → 空格两次后 ${zs2}`);
for (let i = 0; i < 20; i++) await D.page.getByRole('button', { name: '缩小' }).click();
check('缩小有下限 0.5', Math.abs((await st(D.page)).zoom - 0.5) < 1e-6);
for (let i = 0; i < 20; i++) await D.page.getByRole('button', { name: '放大' }).click();
check('放大有上限 3', Math.abs((await st(D.page)).zoom - 3) < 1e-6);
for (let i = 0; i < 4; i++) await D.page.getByRole('button', { name: '缩小' }).click();

// ── 电脑：走到最近的空地块，看提示是不是在头顶 ──
const tmj = await (await fetch(`${BASE}/maps/little-town/town.tmj`)).json();
const W = tmj.width, N = W * tmj.height, coll = new Set(), blocked = new Uint8Array(N);
for (const ts of tmj.tilesets) for (const t of ts.tiles ?? []) if ((t.properties ?? []).some((q) => q.name === 'collides' && q.value === true)) coll.add(ts.firstgid + t.id);
const flat = (ls) => ls.flatMap((l) => (l.type === 'group' ? flat(l.layers) : [l]));
for (const l of flat(tmj.layers)) if (l.type === 'tilelayer') l.data.forEach((g, i) => { if (coll.has(g & 0x1fffffff)) blocked[i] = 1; });
const plotsLayer = flat(tmj.layers).find((l) => l.type === 'objectgroup' && l.name === 'plots');
const me0 = (await st(D.page)).me;
const plots = plotsLayer.objects.map((o) => ({ x: o.x + o.width / 2, y: o.y + o.height / 2 })).sort((a, b) => Math.hypot(a.x - me0.x, a.y - me0.y) - Math.hypot(b.x - me0.x, b.y - me0.y));
const bfs = (from, to) => { const prev = new Map([[from, -1]]), q = [from]; while (q.length) { const c = q.shift(); if (c === to) break; const x = c % W, y = (c / W) | 0; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const nc = (y + dy) * W + x + dx; if (x + dx >= 0 && x + dx < W && y + dy >= 0 && y + dy < tmj.height && !blocked[nc] && !prev.has(nc)) { prev.set(nc, c); q.push(nc); } } } if (!prev.has(to)) return null; const p = []; for (let c = to; c !== -1; c = prev.get(c)) p.unshift(c); return p; };
let hintShown = false;
for (const target of plots.slice(0, 3)) {
  const goal = ((target.y / 32) | 0) * W + ((target.x / 32) | 0);
  for (let i = 0; i < 25 && !hintShown; i++) {
    const s = await st(D.page);
    const p = bfs(((s.me.y + 8) / 32 | 0) * W + (s.me.x / 32 | 0), goal);
    if (!p) break;
    let tgt = null;
    for (const c of p) { const sc = await D.page.evaluate(([x, y]) => window.__town.toScreen(x, y), [(c % W) * 32 + 16, ((c / W) | 0) * 32 + 16]); if (sc.x > 30 && sc.y > 60 && sc.x < 1130 && sc.y < 770) tgt = sc; }
    if (!tgt) break;
    await D.page.mouse.click(tgt.x, tgt.y);
    await sleep(1500);
    hintShown = await D.page.evaluate(() => { const e = document.querySelector('.hint'); return !!e && !e.classList.contains('hide'); });
  }
  if (hintShown) break;
}
check('走到地块旁出现提示', hintShown);
if (hintShown) {
  // 等小人停下再量：建房地比较大，提示出现后小人可能还在往地块中心走，提示会落后几帧
  for (let i = 0, prev = null; i < 20; i++) {
    const m = (await st(D.page)).me;
    if (prev && prev.x === m.x && prev.y === m.y) break;
    prev = m; await sleep(250);
  }
  await sleep(400);
  const g = await D.page.evaluate(() => {
    const s = window.__town.state(); const head = window.__town.toScreen(s.me.x, s.me.y);
    const r = document.querySelector('.hint').getBoundingClientRect();
    return { hx: head.x, hy: head.y, cx: r.left + r.width / 2, bottom: r.bottom, text: document.querySelector('.hint').textContent };
  });
  check('提示在小人头顶（水平居中、在脚的上方 80px 以内）', Math.abs(g.cx - g.hx) < 4 && g.bottom < g.hy && g.hy - g.bottom < 80, `${g.text}，提示底 ${Math.round(g.bottom)} 脚 ${Math.round(g.hy)}，水平差 ${Math.round(g.cx - g.hx)}`);
  await D.page.screenshot({ path: path.join(shots, 'hint-over-head.png') });
  // 换个缩放，提示仍跟着头
  await D.page.getByRole('button', { name: '放大' }).click(); await sleep(400);
  const g2 = await D.page.evaluate(() => { const s = window.__town.state(); const h = window.__town.toScreen(s.me.x, s.me.y); const r = document.querySelector('.hint').getBoundingClientRect(); return { dx: r.left + r.width / 2 - h.x, gap: h.y - r.bottom }; });
  check('缩放后提示仍在头顶', Math.abs(g2.dx) < 4 && g2.gap > 0 && g2.gap < 120, JSON.stringify(g2));
}
check('电脑页面没有脚本错误', D.errors.length === 0, D.errors.slice(0, 2).join(' | '));

// ── 手机：双指张开放大、捏合缩小 ──
const M = await open({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
const cdp = await M.ctx.newCDPSession(M.page);
async function pinch(from, to) {
  const cx = 195, cy = 420, steps = 8;
  const pts = (d) => [{ x: cx - d / 2, y: cy, id: 0 }, { x: cx + d / 2, y: cy, id: 1 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pts(from) });
  for (let i = 1; i <= steps; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pts(from + (to - from) * i / steps) }); await sleep(30); }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(300);
}
const m0 = await st(M.page);
await pinch(80, 200);
const m1 = await st(M.page);
check('手机双指张开放大', m1.zoom > m0.zoom * 1.5, `${m0.zoom} → ${m1.zoom.toFixed(2)}`);
await pinch(200, 80);
const m2 = await st(M.page);
check('手机双指捏合缩小', m2.zoom < m1.zoom / 1.5, `${m1.zoom.toFixed(2)} → ${m2.zoom.toFixed(2)}`);
await sleep(1200);
const m3 = await st(M.page);
check('双指缩放不会让小人走动', Math.hypot(m3.me.x - m0.me.x, m3.me.y - m0.me.y) < 1, `${JSON.stringify(m0.me)} → ${JSON.stringify(m3.me)}`);
await M.page.screenshot({ path: path.join(shots, 'mobile.png') });
check('手机页面没有脚本错误', M.errors.length === 0, M.errors.slice(0, 2).join(' | '));

await browser.close();
const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} 通过；截图在 ${shots}`);
process.exit(bad.length ? 1 : 0);

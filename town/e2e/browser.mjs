#!/usr/bin/env node
// 浏览器端到端测试：两个无头浏览器进入小城镇，互相看见；甲按方向键走动，乙看到甲移动；甲沿路走到门，换到像素岛。
//   node e2e/browser.mjs [--base http://127.0.0.1:8787] [--shots <目录>]
// 不授予摄像头、麦克风权限，不点任何音视频按钮。需要 playwright（用 experiments/papercraft/island-bake 里装的那份）。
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
const browser = await chromium.launch({ headless: true, args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal'] });
async function open(name, skin) {
  const s = await session(name, skin);
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 }, permissions: [] });
  await ctx.addInitScript((v) => { localStorage.setItem('ct.session', v); localStorage.setItem('ct.view', '2d'); if (!localStorage.getItem('ct.lang')) localStorage.setItem('ct.lang', 'zh'); }, JSON.stringify({ token: s.token, user: s.user })); // 这个测试测 2D 画面：先选 2D（小城镇默认 3D）
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${BASE}/t/little-town`);
  await page.waitForFunction(() => window.__town?.state?.(), null, { timeout: 60000 });
  return { page, user: s.user, errors };
}
const st = (p) => p.page.evaluate(() => window.__town.state());

const A = await open('甲', 'a');
const B = await open('乙', 'b');
await sleep(2500);
let sa = await st(A), sb = await st(B);
check('甲看见乙', sa.others.some((o) => o.id === B.user.id), `甲 ${JSON.stringify(sa.me)}，视野 ${sa.others.length} 人`);
check('乙看见甲', sb.others.some((o) => o.id === A.user.id));
await A.page.screenshot({ path: path.join(shots, '01-two-players.png') });

// 甲按住右键走 1.5 秒（先点一下画面获得焦点）
const c0 = await A.page.evaluate(() => { const s = window.__town.state(); return window.__town.toScreen(s.me.x, s.me.y); });
await A.page.mouse.click(c0.x, c0.y);
await sleep(300);
const before = (await st(A)).me;
for (const key of ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp']) { await A.page.keyboard.down(key); await sleep(700); await A.page.keyboard.up(key); }
await sleep(800);
const after = (await st(A)).me;
check('甲用方向键走动', Math.hypot(after.x - before.x, after.y - before.y) > 5, `${JSON.stringify(before)} → ${JSON.stringify(after)}`);
const seen = (await st(B)).others.find((o) => o.id === A.user.id);
check('乙看到甲的新位置', !!seen && Math.hypot(seen.x - after.x, seen.y - after.y) < 40, seen ? `乙眼中 ${Math.round(seen.x)},${Math.round(seen.y)}` : '');

// 门：从地图里找通往像素岛的出口层（重新烘焙会挪位置，不写死）。先在碰撞格上找路，再点路上「画面里看得到的最远一格」，前端自己寻路走过去。
const tmj = await (await fetch(`${BASE}/maps/little-town/town.tmj`)).json();
const N = tmj.width * tmj.height, coll = new Set(), blocked = new Uint8Array(N);
for (const ts of tmj.tilesets) for (const t of ts.tiles ?? []) if ((t.properties ?? []).some((q) => q.name === 'collides' && q.value === true)) coll.add(ts.firstgid + t.id);
const flat = (ls) => ls.flatMap((l) => (l.type === 'group' ? flat(l.layers) : [l]));
for (const l of flat(tmj.layers)) if (l.type === 'tilelayer') l.data.forEach((g, i) => { if (coll.has(g & 0x1fffffff)) blocked[i] = 1; });
const W = tmj.width;
const doorCell = (() => { const l = flat(tmj.layers).find((x) => x.type === 'tilelayer' && (x.properties ?? []).some((q) => q.name === 'exitUrl' && String(q.value).includes('pixel-island'))); const i = l ? l.data.findIndex((g) => g !== 0) : -1; if (i < 0) throw new Error('小城镇没有通往像素岛的门'); return i; })();
const route = (from) => { const prev = new Map([[from, -1]]), q = [from]; while (q.length) { const c = q.shift(); if (c === doorCell) break; const x = c % W, y = (c / W) | 0; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const nc = (y + dy) * W + x + dx; if (x + dx >= 0 && x + dx < W && y + dy >= 0 && y + dy < tmj.height && !blocked[nc] && !prev.has(nc)) { prev.set(nc, c); q.push(nc); } } } if (!prev.has(doorCell)) return null; const p = []; for (let c = doorCell; c !== -1; c = prev.get(c)) p.unshift(c); return p; };
let changed = false, clicks = 0;
for (let i = 0; i < 30 && !changed; i++) {
  const s = await st(A);
  if (!s) { await sleep(1500); continue; } // 正在切换小镇
  if (s.slug !== 'little-town') { changed = true; break; }
  const p = route(((s.me.y + 8) / 32 | 0) * W + (s.me.x / 32 | 0));
  if (!p) { console.log('  没有到门的路，当前', s.me); break; }
  let tgt = null;
  // 只点画布：被聊天框、「附近的人」面板挡住的格子点了也不会走
  for (const c of p) { const sc = await A.page.evaluate(([x, y]) => { const q = window.__town.toScreen(x, y); return { ...q, canvas: document.elementFromPoint(q.x, q.y)?.tagName === 'CANVAS' }; }, [(c % W) * 32 + 16, ((c / W) | 0) * 32 + 16]); if (sc.canvas && sc.x > 30 && sc.y > 60 && sc.x < 1170 && sc.y < 770) tgt = sc; }
  if (!tgt) break;
  await A.page.mouse.click(tgt.x, tgt.y); clicks++;
  await sleep(2500);
}
await A.page.waitForFunction(() => window.__town.state(), null, { timeout: 60000 }).catch(() => {});
const sEnd = (await st(A)) ?? { slug: null };
changed = changed || sEnd.slug !== 'little-town';
check('走到门后换到像素岛', changed && sEnd.slug === 'pixel-island', `点了 ${clicks} 次，现在在 ${sEnd.slug}，地址 ${A.page.url()}`);
await sleep(2500);
await A.page.waitForFunction(() => window.__town.state(), null, { timeout: 60000 }).catch(() => {});
await A.page.screenshot({ path: path.join(shots, '02-after-door.png') });
await B.page.screenshot({ path: path.join(shots, '03-b-view.png') });
check('页面没有脚本错误', A.errors.length + B.errors.length === 0, [...A.errors, ...B.errors].slice(0, 3).join(' | '));
await browser.close();
const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} 通过；截图在 ${shots}`);
process.exit(bad.length ? 1 : 0);

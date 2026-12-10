#!/usr/bin/env node
// 盖房界面端到端测试（只对本地跑，会买地、放方块）：英文界面，2D 走到建房地 → 空格买地 → 背包买建材
// → 空格 → Build（地块面板换成盖房面板）→ 面板里放房子两层、塔、栅栏 → 拆一层 → 切 3D。
//   node e2e/buildpanel.mjs [--base http://127.0.0.1:8787]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const here = path.dirname(new URL(import.meta.url).pathname);
const require = createRequire(path.join(here, '../../experiments/papercraft/island-bake/package.json'));
const { chromium } = require('playwright');

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const BASE = arg('base', 'http://127.0.0.1:8787');
if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(BASE)) { console.log('盖房界面测试会买地、放方块：只对本地跑'); process.exit(2); }
const WS = BASE.replace(/^http/, 'ws');
const shots = path.resolve(arg('shots', path.join(here, 'shots')));
fs.mkdirSync(shots, { recursive: true });
const results = [];
const check = (name, ok, info = '') => { results.push({ name, ok }); console.log(`${ok ? '✅' : '❌'} ${name}${info ? '  ' + info : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = async (p, { method = 'GET', body, token } = {}) => {
  const r = await fetch(BASE + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return r.json().catch(() => ({}));
};
const sess = (name) => api('/api/session', { method: 'POST', body: { name, skin: 'a' } });

// 地主：新手 50 金币，三个帮手各用 50 金币换 1 颗种子 → 200 金币（买地 100，建材 76）
const A = await sess('Builder' + (Date.now() % 1000)); const T = A.token;
for (let i = 0; i < 3; i++) {
  const H = await sess('Helper' + i);
  const o = await api('/api/market/offers', { method: 'POST', token: H.token, body: { give: 'coin', giveQty: 50, want: i < 2 ? 'seed:carrot' : 'seed:tulip', wantQty: 1 } });
  await api(`/api/market/offers/${o.offer?.id ?? o.id}/take`, { method: 'POST', token: T });
}
const bag = async () => (await api('/api/me', { token: T })).inventory ?? {};
check('地主凑到 200 金币', (await bag()).coin === 200, JSON.stringify(await bag()));
const spec = await (await fetch(`${BASE}/maps/little-town/build.json`)).json();

const browser = await chromium.launch({ headless: true, args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal'] });
const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 }, permissions: [] });
await ctx.addInitScript((v) => { localStorage.setItem('ct.session', v); localStorage.setItem('ct.view', '2d'); localStorage.setItem('ct.lang', 'en'); }, JSON.stringify({ token: T, user: A.user }));
const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
await p.goto(`${BASE}/t/little-town`);
await p.waitForFunction(() => window.__town?.state(), null, { timeout: 60000 });

// 碰撞格和寻路（同 browser.mjs）
const tmj = await (await fetch(`${BASE}/maps/little-town/town.tmj`)).json();
const W = tmj.width, coll = new Set(), blocked = new Uint8Array(W * tmj.height);
for (const ts of tmj.tilesets) for (const t of ts.tiles ?? []) if ((t.properties ?? []).some((q) => q.name === 'collides' && q.value === true)) coll.add(ts.firstgid + t.id);
const flat = (ls) => ls.flatMap((l) => (l.type === 'group' ? flat(l.layers) : [l]));
for (const l of flat(tmj.layers)) if (l.type === 'tilelayer') l.data.forEach((g, i) => { if (coll.has(g & 0x1fffffff)) blocked[i] = 1; });
const bfs = (from, to) => {
  const prev = new Map([[from, -1]]), q = [from];
  while (q.length) {
    const c = q.shift(); if (c === to) break;
    const x = c % W, y = (c / W) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const nc = (y + dy) * W + x + dx; if (x + dx >= 0 && x + dx < W && y + dy >= 0 && y + dy < tmj.height && !blocked[nc] && !prev.has(nc)) { prev.set(nc, c); q.push(nc); } }
  }
  if (!prev.has(to)) return null;
  const route = []; for (let c = to; c !== -1; c = prev.get(c)) route.unshift(c); return route;
};

// 最近的无主建房地：页面拿不到地块主人，用协议连一次看欢迎包
const peek = await sess('Peek');
const ws = new WebSocket(`${WS}/ws/little-town?token=${encodeURIComponent(peek.token)}`);
const wel = await new Promise((res, rej) => { ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'welcome') res(m); }; setTimeout(() => rej(new Error('no welcome')), 15000); });
ws.close();
const me0 = (await p.evaluate(() => window.__town.state())).me;
const lot = wel.plots.filter((q) => q.kind === 'lot' && !q.owner && spec.lots[q.id]).sort((a, c) => Math.hypot(a.x - me0.x, a.y - me0.y) - Math.hypot(c.x - me0.x, c.y - me0.y))[0];
if (!lot) { check('有无主的建房地', false); process.exit(1); }
// 走到这块地中间那一列（点画布，前端自己寻路）
const mid = spec.lots[lot.id].cols[4], goal = spec.cells[`${mid[0]},${mid[1]}`][0];
for (let i = 0; i < 30; i++) {
  const s = await p.evaluate(() => window.__town.state()); const cur = (((s.me.y + 8) / 32) | 0) * W + ((s.me.x / 32) | 0);
  if (cur === goal) break;
  const route = bfs(cur, goal); if (!route) break;
  let tgt = null;
  for (const c of route) {
    const sc = await p.evaluate(([x, y]) => { const q = window.__town.toScreen(x, y); return { ...q, canvas: document.elementFromPoint(q.x, q.y)?.tagName === 'CANVAS' }; }, [(c % W) * 32 + 16, ((c / W) | 0) * 32 + 16]);
    if (sc.canvas && sc.x > 30 && sc.y > 60 && sc.x < 1170 && sc.y < 770) tgt = sc;
  }
  if (!tgt) break; await p.mouse.click(tgt.x, tgt.y); await sleep(1800);
}
const buttons = () => p.evaluate(() => [...document.querySelectorAll('.modal button')].map((x) => x.textContent.trim()));
const clickText = (re) => p.evaluate((src) => { const r = new RegExp(src); const btn = [...document.querySelectorAll('.modal button, .topbar button, button')].find((x) => r.test(x.textContent.trim())); btn?.click(); return btn ? btn.textContent.trim() : null; }, re.source);
const closeModals = () => p.evaluate(() => { for (const b of [...document.querySelectorAll('.modal .icon-btn')].reverse()) b.click(); });
const modals = () => p.evaluate(() => document.querySelectorAll('.modal').length);

await p.keyboard.press('Space'); await sleep(800);
check('走到建房地，空格打开地块面板', (await buttons()).includes('Buy with coins'), JSON.stringify(await buttons()));
await clickText(/^Buy with coins$/); await sleep(1500);
check('用金币买下建房地', (await bag()).coin === 100, JSON.stringify(await bag()));
await closeModals(); await sleep(300);
await clickText(/Bag$/); await sleep(1000);
await p.evaluate(async () => {
  const rows = [...document.querySelectorAll('.modal .item')];
  const press = async (name, label, times) => { const row = rows.find((r) => r.textContent.includes(name)); for (let i = 0; i < times; i++) { [...row.querySelectorAll('button')].find((x) => x.textContent === label)?.click(); await new Promise((r) => setTimeout(r, 400)); } };
  await press('Wood', 'Buy 1', 5); await press('Paper brick', 'Buy 1', 2); await press('Stone', 'Buy 10', 1);
});
await sleep(800);
const inv0 = await bag();
check('背包里买到建材', inv0['mat:wood'] === 5 && inv0['mat:paper'] === 2 && inv0['mat:stone'] === 10, JSON.stringify(inv0));
await p.evaluate(() => {
  const row = [...document.querySelectorAll('.modal .item')].find((r) => r.textContent.includes('Carrot seeds'));
  [...(row?.querySelectorAll('button') ?? [])].find((x) => x.textContent === 'Buy 1')?.click();
});
await sleep(1200);
const invSeed = await bag();
check('背包里买到种子（胡萝卜 3 金币）', invSeed['seed:carrot'] === (inv0['seed:carrot'] ?? 0) + 1 && invSeed.coin === inv0.coin - 3, JSON.stringify(invSeed));
await closeModals(); await sleep(300);

await p.keyboard.press('Space'); await sleep(800);
check('自己的建房地有 Build 按钮', (await buttons()).includes('Build'), JSON.stringify(await buttons()));
await clickText(/^Build$/); await sleep(1000);
check('打开盖房面板时地块面板关掉（只剩一个弹窗）', (await modals()) === 1 && !!(await p.$('.build-grid')), `弹窗 ${await modals()}`);
const clickCell = async (i) => { const bs = await p.$$('.build-grid .build-cell:not(.gap)'); await bs[i]?.click(); await sleep(1000); };
await clickText(/^House/); await clickCell(4); await clickCell(4);
await clickText(/^Tower/); await clickCell(0);
await clickText(/^Fence/); await clickCell(8);
await sleep(600);
const grid = await p.evaluate(() => [...document.querySelectorAll('.build-grid .build-cell')].map((x) => x.textContent.trim()));
check('网格显示两层房子、塔、栅栏', grid[4] === '2 · House' && grid[0] === '1 · Tower' && grid[8] === '1 · Fence', grid.join(' | '));
const kinds = await p.evaluate(() => [...document.querySelectorAll('.build-kinds button')].map((x) => x.textContent).join(' / '));
check('花费旁的背包存量跟着变（木头 0、石头 7）', kinds.includes('Wood ×2 (bag 0)') && kinds.includes('Stone ×3 (bag 7)'), kinds);
await p.screenshot({ path: path.join(shots, 'build-panel.png') });
await clickText(/^Remove$/); await sleep(300);
await clickCell(4);
const grid2 = await p.evaluate(() => [...document.querySelectorAll('.build-grid .build-cell')].map((x) => x.textContent.trim()));
const inv1 = await bag();
check('拆掉房子最上面一层，退 1 木头', grid2[4] === '1 · House' && inv1['mat:wood'] === 1, `${grid2[4]} ${JSON.stringify(inv1)}`);
await closeModals(); await sleep(300);
await p.screenshot({ path: path.join(shots, 'build-2d.png') });
await clickText(/^3D$/); await sleep(9000);
const st = await p.evaluate(() => window.__town.state());
await p.screenshot({ path: path.join(shots, 'build-3d.png') });
check('切到 3D 后方块重放，没有脚本错误', st.mode === '3d' && errs.length === 0, errs.join(' / ').slice(0, 300));
await browser.close();
const bad = results.filter((x) => !x.ok);
console.log(`\n${results.length - bad.length}/${results.length} 通过；截图在 ${shots}`);
process.exit(bad.length ? 1 : 0);

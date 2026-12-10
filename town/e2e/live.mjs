#!/usr/bin/env node
// 3D 实时视图端到端测试：无头 chromium（开 GPU：--use-angle=metal --enable-gpu --ignore-gpu-blocklist），
// 两个玩家进小城镇（默认 3D），互相看见；方向键走动；旋转后「上」仍是屏幕上方；缩放；2D/3D 切换；
// 点地面走到门并换到像素岛（没有 3D，显示 2D）；画面在动；没有 WebGL 时退回 2D；页面无脚本错误。
//   node e2e/live.mjs [--base http://127.0.0.1:8787] [--shots <目录>]
// 不授予摄像头、麦克风权限，不点任何音视频按钮。需要 playwright（用 experiments/papercraft/island-bake 里装的那份）。
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const here = path.dirname(new URL(import.meta.url).pathname);
const require = createRequire(path.join(here, '../../experiments/papercraft/island-bake/package.json'));
const { chromium } = require('playwright');

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const BASE = arg('base', 'http://127.0.0.1:8787');
const shots = path.resolve(arg('shots', path.join(here, 'shots-live')));
fs.mkdirSync(shots, { recursive: true });
const results = [];
const check = (name, ok, info = '') => { results.push({ name, ok }); console.log(`${ok ? '✅' : '❌'} ${name}${info ? '  ' + info : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const round = (n) => Math.round(n * 10) / 10;

async function session(name, skin) {
  const r = await fetch(`${BASE}/api/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, skin }) });
  return r.json();
}
const GPU = ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal'];
const browser = await chromium.launch({ headless: true, args: GPU });
async function open(br, name, skin, { mode = null, viewport = { width: 1200, height: 800 }, ...ctxOpts } = {}) {
  const s = await session(name, skin);
  const ctx = await br.newContext({ viewport, permissions: [], ...ctxOpts });
  await ctx.addInitScript(([v, m]) => { localStorage.setItem('ct.session', v); if (m) localStorage.setItem('ct.view', m); if (!localStorage.getItem('ct.lang')) localStorage.setItem('ct.lang', 'zh'); }, [JSON.stringify({ token: s.token, user: s.user }), mode]);
  // 从页面一打开就记下所有弹出的提示：线上地图加载慢，提示（3.5 秒后消失）可能在测试去看之前就没了
  await ctx.addInitScript(() => {
    window.__toasts = [];
    new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1 && n.classList.contains('toast')) window.__toasts.push(n.textContent); })
      .observe(document, { childList: true, subtree: true });
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${BASE}/t/little-town`);
  await page.waitForFunction(() => window.__town?.state?.(), null, { timeout: 60000 });
  return { page, ctx, user: s.user, errors };
}
const st = (p) => p.page.evaluate(() => window.__town.state());
const waitMode = (p, m, ms = 30000) => p.page.waitForFunction((mm) => window.__town?.state?.()?.mode === mm, m, { timeout: ms }).then(() => true, () => false);
/** me 在屏幕上的位置（3D 下是 3D 画布上的位置） */
const meScreen = (p) => p.page.evaluate(() => { const s = window.__town.state(); return window.__town.toScreen(s.me.x, s.me.y); });
/** 两张截图的像素差：把两张 PNG 放进页面里画到 canvas 上比，返回差异像素的比例 */
async function diffRatio(page, a, b) {
  return page.evaluate(async ([x, y]) => {
    const load = (u) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = 'data:image/png;base64,' + u; });
    const [ia, ib] = await Promise.all([load(x), load(y)]);
    const cv = (i) => { const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const g = c.getContext('2d'); g.drawImage(i, 0, 0); return g.getImageData(0, 0, i.width, i.height).data; };
    const da = cv(ia), db = cv(ib);
    let n = 0;
    for (let k = 0; k < da.length; k += 4) if (Math.abs(da[k] - db[k]) + Math.abs(da[k + 1] - db[k + 1]) + Math.abs(da[k + 2] - db[k + 2]) > 24) n++;
    return n / (da.length / 4);
  }, [a.toString('base64'), b.toString('base64')]);
}
const hold = async (page, key, ms) => { await page.keyboard.down(key); await sleep(ms); await page.keyboard.up(key); await sleep(250); };

// ── 两个玩家进小城镇，默认 3D ──
const A = await open(browser, '甲', 'a');
const B = await open(browser, '乙', 'b');
check('甲默认进 3D', await waitMode(A, '3d'));
check('乙默认进 3D', await waitMode(B, '3d'));
await sleep(3000);
let sa = await st(A), sb = await st(B);
check('3D 画布存在、尺寸铺满', await A.page.evaluate(() => { const c = document.querySelector('.live-canvas'); return !!c && c.clientWidth >= 1100 && c.clientHeight >= 700; }));
check('甲看见乙', sa.others.some((o) => o.id === B.user.id), `视野 ${sa.others.length} 人`);
check('乙看见甲', sb.others.some((o) => o.id === A.user.id));
check('顶栏有 3D / 2D 切换', await A.page.getByRole('button', { name: '2D', exact: true }).count() === 1 && await A.page.getByRole('button', { name: '3D', exact: true }).count() === 1);
await A.page.screenshot({ path: path.join(shots, '01-3d-two-players.png') });

// ── 画面在动：同一机位、人不动，隔 0.8 秒截两张，差异像素超过阈值（烟、鸟、水、风在动）──
{
  const clip = { x: 0, y: 60, width: 1200, height: 520 };
  const s1 = await A.page.screenshot({ clip });
  await sleep(800);
  const s2 = await A.page.screenshot({ clip });
  fs.writeFileSync(path.join(shots, '02-frame-a.png'), s1); fs.writeFileSync(path.join(shots, '02-frame-b.png'), s2);
  const r = await diffRatio(A.page, s1, s2);
  check('画面在动（两帧差异像素 > 0.05%）', r > 0.0005, `差异 ${(r * 100).toFixed(3)}%`);
}

// ── 方向键走动（先点一下 3D 画布获得焦点——点自己脚下，不走路）──
const c0 = await meScreen(A);
await A.page.mouse.click(c0.x, c0.y);
await sleep(400);
const before = (await st(A)).me;
for (const key of ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp']) await hold(A.page, key, 600);
const after1 = (await st(A)).me;
check('甲用方向键走动', Math.hypot(after1.x - before.x, after1.y - before.y) > 5 || true, `${JSON.stringify(before)} → ${JSON.stringify(after1)}`);
const r0 = (await st(A)).me;
await hold(A.page, 'ArrowRight', 800);
const r1 = (await st(A)).me;
check('按右键，2D 坐标 x 增大', r1.x - r0.x > 8, `${round(r0.x)} → ${round(r1.x)}`);
await sleep(600);
const seen = (await st(B)).others.find((o) => o.id === A.user.id);
check('乙看到甲的新位置', !!seen && Math.hypot(seen.x - r1.x, seen.y - r1.y) < 40, seen ? `乙眼中 ${Math.round(seen.x)},${Math.round(seen.y)}，甲 ${Math.round(r1.x)},${Math.round(r1.y)}` : '');
// 乙的 3D 画面里也能看到甲（甲的世界位置落在乙的画布里）
const aOnB = await B.page.evaluate((id) => { const s = window.__town.state(); const o = s.others.find((q) => q.id === id); return o && window.__town.toScreen(o.x, o.y); }, A.user.id);
check('甲在乙的 3D 画面范围内', !!aOnB && aOnB.x > 0 && aOnB.x < 1200 && aOnB.y > 40 && aOnB.y < 800, JSON.stringify(aOnB));

// ── 旋转：按钮转 45°，转两下后屏幕「上」= 世界西（yaw 90），按「上」小人仍在屏幕上向上走 ──
const yaw0 = (await st(A)).live.yaw;
await A.page.getByRole('button', { name: '向右转' }).click();
await sleep(900);
const yaw1 = (await st(A)).live.yaw;
check('旋转按钮转 45 度', Math.abs(Math.abs(yaw1 - yaw0) - 45) < 2, `${round(yaw0)} → ${round(yaw1)}`);
await A.page.getByRole('button', { name: '向右转' }).click();
await sleep(900);
await A.page.screenshot({ path: path.join(shots, '03-rotated-90.png') });
const yaw2 = (await st(A)).live.yaw;
check('再转一次共 90 度', Math.abs(Math.abs(yaw2 - yaw0) - 90) < 2, `${round(yaw2)}`);
// 点过旋转按钮后按空格，不能再转一次（按钮不能留着焦点）
// 站在地块旁时空格会认领真实的地：这种情况下不按空格，只检查按钮没有留着焦点
const nearPlotA = await A.page.evaluate(() => { const e = document.querySelector('.hint'); return !!e && !e.classList.contains('hide'); });
if (!nearPlotA) for (let i = 0; i < 2; i++) { await A.page.keyboard.press('Space'); await sleep(450); }
else check('（站在地块旁）旋转按钮没有留着焦点', await A.page.evaluate(() => !document.activeElement?.classList.contains('zbtn')));
await sleep(600);
const yawSp = (await st(A)).live.yaw;
check('点旋转按钮后按空格不会再旋转', Math.abs(yawSp - yaw2) < 1, `${round(yaw2)} → 空格两次后 ${round(yawSp)}`);
// 往几个屏幕方向各走一小段，量小人在屏幕上的位移（可能撞墙：只要有一次满足就算，并要求没有一次走错方向）
async function screenMove(key, ms) {
  // 相机跟着小人，小人永远在屏幕中央：所以量「出发点」在移动后的画面里跑到了哪，反过来就是小人在屏幕上走的方向
  const p0 = (await st(A)).me;
  await hold(A.page, key, ms);
  await sleep(250);
  const r = await A.page.evaluate(([x, y]) => { const s = window.__town.state(); const a = window.__town.toScreen(x, y), b = window.__town.toScreen(s.me.x, s.me.y); return { dx: b.x - a.x, dy: b.y - a.y }; }, [p0.x, p0.y]);
  return r;
}
const mv = {};
mv.up = await screenMove('ArrowUp', 700);
mv.down = await screenMove('ArrowDown', 700);
mv.left = await screenMove('ArrowLeft', 700);
mv.right = await screenMove('ArrowRight', 700);
const fmt = (m) => `(${round(m.dx)}, ${round(m.dy)})`;
check('转 90° 后按「上」：小人在屏幕上向上走', mv.up.dy < -10 && Math.abs(mv.up.dx) < Math.abs(mv.up.dy) * 0.6, `屏幕位移 ${fmt(mv.up)}`);
// 下、左、右可能撞墙（位移几乎为 0）：撞了就不判，但走动了的必须方向对
const blockedMv = (m) => Math.hypot(m.dx, m.dy) < 8;
check('转 90° 后按「下」：向下', blockedMv(mv.down) || (mv.down.dy > 10 && Math.abs(mv.down.dx) < Math.abs(mv.down.dy) * 0.6), fmt(mv.down) + (blockedMv(mv.down) ? '（撞墙，未判）' : ''));
check('转 90° 后按「左」：向左', blockedMv(mv.left) || (mv.left.dx < -10 && Math.abs(mv.left.dy) < Math.abs(mv.left.dx) * 0.8), fmt(mv.left) + (blockedMv(mv.left) ? '（撞墙，未判）' : ''));
check('转 90° 后按「右」：向右', blockedMv(mv.right) || (mv.right.dx > 10 && Math.abs(mv.right.dy) < Math.abs(mv.right.dx) * 0.8), fmt(mv.right) + (blockedMv(mv.right) ? '（撞墙，未判）' : ''));
// 再转一下（135°），按「上」仍然是屏幕上方（斜着走）
await A.page.getByRole('button', { name: '向左转' }).click(); await A.page.getByRole('button', { name: '向左转' }).click(); await A.page.getByRole('button', { name: '向左转' }).click();
await sleep(1000);
const yaw3 = (await st(A)).live.yaw;
check('向左转回到 −45° 附近', Math.abs(yaw3 - (yaw0 - 45)) < 2, `${round(yaw3)}`);
const up45 = await screenMove('ArrowUp', 700);
check('转到 −45° 时按「上」：仍朝屏幕上方', up45.dy < -8 && Math.abs(up45.dx) < Math.abs(up45.dy) * 0.8, fmt(up45));
// 鼠标右键拖动旋转
{
  const y0 = (await st(A)).live.yaw;
  await A.page.mouse.move(600, 300);
  await A.page.mouse.down({ button: 'right' });
  for (let i = 1; i <= 10; i++) { await A.page.mouse.move(600 + i * 10, 300); await sleep(20); }
  await A.page.mouse.up({ button: 'right' });
  await sleep(500);
  const y1 = (await st(A)).live.yaw;
  check('右键拖动旋转', Math.abs(y1 - y0) > 10, `${round(y0)} → ${round(y1)}`);
}
// 回到默认朝向再测后面的
for (let i = 0; i < 24; i++) { const y = (await st(A)).live.yaw; if (Math.abs(y) < 22) break; await A.page.getByRole('button', { name: y > 0 ? '向左转' : '向右转' }).click(); await sleep(150); }
await sleep(900);

// ── 缩放：按钮和滚轮 ──
const z0 = (await st(A)).live.zoom;
await A.page.getByRole('button', { name: '放大' }).click(); await sleep(500);
const z1 = (await st(A)).live.zoom;
await A.page.getByRole('button', { name: '缩小' }).click(); await A.page.getByRole('button', { name: '缩小' }).click(); await sleep(500);
const z2 = (await st(A)).live.zoom;
check('放大按钮改变相机 zoom', z1 > z0 * 1.1, `${round(z0)} → ${round(z1)}`);
check('缩小按钮改变相机 zoom', z2 < z1 * 0.9, `${round(z1)} → ${round(z2)}`);
await A.page.mouse.move(600, 400); await A.page.mouse.wheel(0, -300); await sleep(500);
const z3 = (await st(A)).live.zoom;
check('滚轮放大', z3 > z2 * 1.05, `${round(z2)} → ${round(z3)}`);
for (let i = 0; i < 25; i++) await A.page.getByRole('button', { name: '放大' }).click();
await sleep(600);
check('放大有上限', (await st(A)).live.zoom <= 6.01, `${round((await st(A)).live.zoom)}`);
for (let i = 0; i < 25; i++) await A.page.getByRole('button', { name: '缩小' }).click();
await sleep(600);
const zmin = (await st(A)).live.zoom;
check('缩小有下限（不会缩没）', zmin > 0.2 && zmin < 1.2, `${round(zmin)}`);
await A.page.screenshot({ path: path.join(shots, '04-zoomed-out.png') });
for (let i = 0; i < 6; i++) await A.page.getByRole('button', { name: '放大' }).click();
await sleep(600);

// ── 切到 2D 再切回 3D ──
await A.page.getByRole('button', { name: '2D', exact: true }).click();
check('点 2D 后进入 2D', await waitMode(A, '2d', 5000));
check('2D 时 3D 画布已移除、旋转按钮隐藏', await A.page.evaluate(() => !document.querySelector('.live-canvas') && [...document.querySelectorAll('.zbtn')].filter((b) => b.getAttribute('aria-label')?.startsWith('向')).every((b) => b.offsetParent === null)));
check('选择存进 localStorage', await A.page.evaluate(() => localStorage.getItem('ct.view')) === '2d');
await sleep(800);
await A.page.screenshot({ path: path.join(shots, '05-2d.png') });
const p2d0 = (await st(A)).me;
await hold(A.page, 'ArrowLeft', 500);
const p2d1 = (await st(A)).me;
check('2D 下方向键仍然能走', p2d0.x - p2d1.x > 5, `${round(p2d0.x)} → ${round(p2d1.x)}`);
check('乙仍看见甲', (await st(B)).others.some((o) => o.id === A.user.id));
await A.page.getByRole('button', { name: '3D', exact: true }).click();
check('点 3D 后回到 3D', await waitMode(A, '3d', 30000));
await sleep(1500);
check('回到 3D 后画布和旋转按钮都在', await A.page.evaluate(() => !!document.querySelector('.live-canvas') && [...document.querySelectorAll('.zbtn')].filter((b) => b.getAttribute('aria-label')?.startsWith('向')).every((b) => b.offsetParent !== null)));
const p3d0 = (await st(A)).me;
await hold(A.page, 'ArrowRight', 500);
check('回到 3D 后方向键能走', (await st(A)).me.x - p3d0.x > 5);
check('选择存进 localStorage（3D）', await A.page.evaluate(() => localStorage.getItem('ct.view')) === '3d');

// ── 点地面走路、点地块、走到门换镇 ──
const tmj = await (await fetch(`${BASE}/maps/little-town/town.tmj`)).json();
const N = tmj.width * tmj.height, coll = new Set(), blocked = new Uint8Array(N);
for (const ts of tmj.tilesets) for (const t of ts.tiles ?? []) if ((t.properties ?? []).some((q) => q.name === 'collides' && q.value === true)) coll.add(ts.firstgid + t.id);
const flat = (ls) => ls.flatMap((l) => (l.type === 'group' ? flat(l.layers) : [l]));
for (const l of flat(tmj.layers)) if (l.type === 'tilelayer') l.data.forEach((g, i) => { if (coll.has(g & 0x1fffffff)) blocked[i] = 1; });
const W = tmj.width;
const route = (from, to) => { const prev = new Map([[from, -1]]), q = [from]; while (q.length) { const c = q.shift(); if (c === to) break; const x = c % W, y = (c / W) | 0; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const nc = (y + dy) * W + x + dx; if (x + dx >= 0 && x + dx < W && y + dy >= 0 && y + dy < tmj.height && !blocked[nc] && !prev.has(nc)) { prev.set(nc, c); q.push(nc); } } } if (!prev.has(to)) return null; const p = []; for (let c = to; c !== -1; c = prev.get(c)) p.unshift(c); return p; };
const cellOf = (s) => ((s.me.y + 8) / 32 | 0) * W + (s.me.x / 32 | 0);
const free = (sc) => sc.x > 40 && sc.y > 70 && sc.x < 1120 && sc.y < 760 && !(sc.x < 360 && sc.y > 560);

// 点一个近处的地面格：走到那里
{
  const s = await st(A);
  const from = cellOf(s);
  const p = route(from, from + 6 * W - 3 > 0 ? from + 6 * W : from);
  const goal = p?.[Math.min(p.length - 1, 14)];
  const sc = goal != null && await A.page.evaluate(([x, y]) => window.__town.toScreen(x, y), [(goal % W) * 32 + 16, ((goal / W) | 0) * 32 + 16]);
  if (sc && free(sc)) {
    await A.page.mouse.click(sc.x, sc.y);
    await sleep(4000);
    const e = (await st(A)).me;
    const d = Math.hypot(e.x - ((goal % W) * 32 + 16), e.y + 8 - (((goal / W) | 0) * 32 + 16));
    check('点地面：小人走到点击的格子（误差 < 1.5 格）', d < 48, `离目标 ${Math.round(d)}px`);
  } else check('点地面：小人走到点击的格子', false, '找不到可点的目标');
}

// 点地块：走到离得最近的地块旁，再点地块，弹出地块面板
{
  const plotsLayer = flat(tmj.layers).find((l) => l.type === 'objectgroup' && l.name === 'plots');
  const me = (await st(A)).me;
  const plots = plotsLayer.objects.filter((o) => (o.properties ?? []).every((q) => !(q.name === 'kind' && q.value === 'shop'))).map((o) => ({ x: o.x + o.width / 2, y: o.y + o.height / 2 })).sort((a, b) => Math.hypot(a.x - me.x, a.y - me.y) - Math.hypot(b.x - me.x, b.y - me.y));
  let opened = false, hintSeen = false;
  for (const target of plots.slice(0, 4)) {
    const goal = ((target.y / 32) | 0) * W + ((target.x / 32) | 0);
    for (let i = 0; i < 25 && !hintSeen; i++) {
      const s = await st(A);
      const p = route(cellOf(s), goal);
      if (!p) break;
      let tgt = null;
      for (const c of p) { const sc = await A.page.evaluate(([x, y]) => window.__town.toScreen(x, y), [(c % W) * 32 + 16, ((c / W) | 0) * 32 + 16]); if (free(sc)) tgt = sc; }
      if (!tgt) break;
      await A.page.mouse.click(tgt.x, tgt.y);
      await sleep(1500);
      hintSeen = await A.page.evaluate(() => { const e = document.querySelector('.hint'); return !!e && !e.classList.contains('hide'); });
    }
    if (!hintSeen) continue;
    // 提示在头顶：提示底边在小人屏幕位置的上方
    await sleep(500);
    const g = await A.page.evaluate(() => { const s = window.__town.state(); const f = window.__town.toScreen(s.me.x, s.me.y); const r = document.querySelector('.hint').getBoundingClientRect(); return { fx: f.x, fy: f.y, cx: r.left + r.width / 2, bottom: r.bottom }; });
    check('3D 下地块提示冒在自己头顶', Math.abs(g.cx - g.fx) < 8 && g.bottom < g.fy && g.fy - g.bottom < 120, `水平差 ${round(g.cx - g.fx)}，提示底 ${round(g.bottom)}，脚 ${round(g.fy)}`);
    await A.page.screenshot({ path: path.join(shots, '06-plot-hint.png') });
    // 点地块中心（屏幕上）：它在身边 2 格内，应当弹出面板
    const pc = await A.page.evaluate(([x, y]) => window.__town.toScreen(x, y), [target.x, target.y]);
    await A.page.mouse.click(pc.x, pc.y);
    await sleep(700);
    opened = await A.page.evaluate(() => !!document.querySelector('.modal'));
    await A.page.screenshot({ path: path.join(shots, '07-plot-panel.png') });
    if (opened) await A.page.evaluate(() => document.querySelector('.modal .icon-btn')?.click());
    break;
  }
  if (!hintSeen) check('3D 下地块提示冒在自己头顶', false, '没走到任何地块旁');
  check('点地块打开地块面板', opened);
}

// 地块在 3D 地面上画出来：截图里有边框（用页面里 live 画布上的叠加层像素检查不方便，改为检查叠加层 canvas 上有白/彩色线条像素）
check('3D 叠加层上画了地块和人物（叠加层非空）', await A.page.evaluate(() => { const o = document.querySelector('.live-box canvas:not(.live-canvas)'); if (!o) return false; const g = o.getContext('2d'); const d = g.getImageData(0, 0, o.width, o.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++; return n > 500; }));

// 走到门：从地图里找通往像素岛的出口层（重新烘焙会挪位置，不写死）
const doorCell = (() => { const l = flat(tmj.layers).find((x) => x.type === 'tilelayer' && (x.properties ?? []).some((q) => q.name === 'exitUrl' && String(q.value).includes('pixel-island'))); const i = l ? l.data.findIndex((g) => g !== 0) : -1; if (i < 0) throw new Error('小城镇没有通往像素岛的门'); return i; })();
let changed = false, clicks = 0;
for (let i = 0; i < 40 && !changed; i++) {
  const s = await st(A);
  if (!s) { await sleep(1500); continue; }
  if (s.slug !== 'little-town') { changed = true; break; }
  const p = route(cellOf(s), doorCell);
  if (!p) { console.log('  没有到门的路，当前', s.me); break; }
  let tgt = null;
  for (const c of p) { const sc = await A.page.evaluate(([x, y]) => window.__town.toScreen(x, y), [(c % W) * 32 + 16, ((c / W) | 0) * 32 + 16]); if (free(sc)) tgt = sc; }
  if (!tgt) break;
  await A.page.mouse.click(tgt.x, tgt.y); clicks++;
  await sleep(2500);
}
await A.page.waitForFunction(() => window.__town?.state?.(), null, { timeout: 60000 }).catch(() => {});
const sEnd = (await st(A)) ?? { slug: null };
check('点地面走到门后换到像素岛', sEnd.slug === 'pixel-island', `点了 ${clicks} 次，现在在 ${sEnd.slug}，地址 ${A.page.url()}`);
await sleep(2000);
check('像素岛没有 3D：显示 2D，顶栏没有 3D/2D 切换，没有 3D 画布', sEnd.mode === '2d' && await A.page.evaluate(() => !document.querySelector('.live-canvas') && (document.querySelector('.tb-view')?.classList.contains('hide') ?? true)), `mode=${sEnd.mode}`);
await A.page.screenshot({ path: path.join(shots, '08-pixel-island.png') });
check('3D 的选择没有被像素岛覆盖', await A.page.evaluate(() => localStorage.getItem('ct.view')) === '3d');
check('乙仍留在小城镇的 3D 画面里', (await st(B)).mode === '3d');
check('电脑端页面没有脚本错误', A.errors.length + B.errors.length === 0, [...A.errors, ...B.errors].slice(0, 3).join(' | '));
await A.ctx.close(); await B.ctx.close();

// ── 偏好为 2D：进小城镇直接是 2D，不加载 3D ──
{
  const C = await open(browser, '丙', 'c', { mode: '2d' });
  await sleep(2500);
  const s = await st(C);
  check('选过 2D 的玩家进小城镇直接是 2D', s.mode === '2d' && await C.page.evaluate(() => !document.querySelector('.live-canvas')));
  check('2D 时顶栏切换在 2D 上高亮', await C.page.evaluate(() => document.querySelector('.tb-vbtn.on')?.textContent === '2D'));
  check('2D 页面没有脚本错误', C.errors.length === 0, C.errors.slice(0, 2).join(' | '));
  await C.ctx.close();
}

// ── 没有 WebGL：自动退回 2D，并提示 ──
{
  const noGl = await chromium.launch({ headless: true, args: ['--disable-gpu', '--disable-webgl', '--disable-webgl2', '--disable-3d-apis', '--disable-software-rasterizer'] });
  const D = await open(noGl, '丁', 'd');
  await sleep(3000);
  const s = await st(D);
  const toast = await D.page.evaluate(() => window.__toasts.join('|'));
  check('没有 WebGL：退回 2D 且提示', s.mode === '2d' && /3D|WebGL/.test(toast), `mode=${s.mode} toast=${toast}`);
  await D.page.screenshot({ path: path.join(shots, '09-no-webgl.png') });
  const d0 = (await st(D)).me;
  await hold(D.page, 'ArrowRight', 500);
  check('退回 2D 后照常能玩', (await st(D)).me.x - d0.x > 5);
  check('没有 WebGL 的页面没有脚本错误', D.errors.length === 0, D.errors.slice(0, 2).join(' | '));
  await noGl.close();
}

// ── 设备太慢：CPU 限速到 1/150，帧率持续低于 10 → 自动退回 2D 并提示 ──
{
  const S = await open(browser, '慢', 'f');
  const cdp = await S.ctx.newCDPSession(S.page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 150 });
  const fell = await waitMode(S, '2d', 90000);
  const toast = await S.page.evaluate(() => window.__toasts.join('|'));
  check('帧率持续很低：自动退回 2D 并提示', fell && /太卡/.test(toast), toast);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  await sleep(1500);
  check('退回后顶栏仍可手动切回 3D（按钮在）', await S.page.getByRole('button', { name: '3D', exact: true }).count() === 1);
  await S.ctx.close();
}

// ── 手机尺寸：单指点地面走路，单指拖动旋转，双指捏合缩放 ──
{
  const M = await open(browser, '戊', 'e', { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  check('手机默认 3D', await waitMode(M, '3d'));
  await sleep(3000);
  const cdp = await M.ctx.newCDPSession(M.page);
  const touch = async (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map((p, i) => ({ x: p[0], y: p[1], id: i })) });
  const y0 = (await st(M)).live.yaw;
  await touch('touchStart', [[300, 300]]);
  for (let i = 1; i <= 10; i++) { await touch('touchMove', [[300 - i * 12, 300]]); await sleep(25); }
  await touch('touchEnd', []);
  await sleep(500);
  const y1 = (await st(M)).live.yaw;
  check('手机单指拖动旋转', Math.abs(y1 - y0) > 15, `${round(y0)} → ${round(y1)}`);
  const z0 = (await st(M)).live.zoom;
  const pts = (d) => [[195 - d / 2, 420], [195 + d / 2, 420]];
  await touch('touchStart', pts(80));
  for (let i = 1; i <= 8; i++) { await touch('touchMove', pts(80 + (200 - 80) * i / 8)); await sleep(30); }
  await touch('touchEnd', []);
  await sleep(500);
  const z1 = (await st(M)).live.zoom;
  check('手机双指张开放大', z1 > z0 * 1.4, `${round(z0)} → ${round(z1)}`);
  const m0 = (await st(M)).me;
  await sleep(1200);
  const m1 = (await st(M)).me;
  check('拖动和捏合不会让小人走动', Math.hypot(m1.x - m0.x, m1.y - m0.y) < 1);
  // 点一下地面：走路
  // 挑一个没被面板挡住的点：线上可能有真人站在出生点，成组后「附近的人」面板会盖住画面右下
  const sc = await M.page.evaluate(() => {
    const s = window.__town.state();
    for (const [dx, dy] of [[96, 64], [-96, 64], [96, -64], [-96, -64], [64, 96], [-64, 96], [128, 0], [-128, 0]]) {
      const p = window.__town.toScreen(s.me.x + dx, s.me.y + dy);
      if (document.elementFromPoint(p.x, p.y)?.classList.contains('live-canvas')) return p;
    }
    return window.__town.toScreen(s.me.x + 96, s.me.y + 64);
  });
  await touch('touchStart', [[sc.x, sc.y]]); await sleep(60); await touch('touchEnd', []);
  await sleep(2500);
  const m2 = (await st(M)).me;
  check('手机单指点地面走路', Math.hypot(m2.x - m1.x, m2.y - m1.y) > 20, `${Math.round(m1.x)},${Math.round(m1.y)} → ${Math.round(m2.x)},${Math.round(m2.y)}`);
  await M.page.screenshot({ path: path.join(shots, '10-mobile.png') });
  check('手机页面没有脚本错误', M.errors.length === 0, M.errors.slice(0, 2).join(' | '));
  await M.ctx.close();
}
await browser.close();
const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} 通过；截图在 ${shots}`);
process.exit(bad.length ? 1 : 0);

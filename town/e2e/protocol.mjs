#!/usr/bin/env node
// 协议级端到端测试：两个玩家同时进小城镇，验证看见彼此、成组、聊天、信令、菜地、集市、入口。
//   node e2e/protocol.mjs [--base http://127.0.0.1:8787] [--harvest]   （--harvest 会多等 2 分钟验证收获）
// 只用 Node 自带的 fetch 和 WebSocket。
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const BASE = arg('base', 'http://127.0.0.1:8787');
const WS = BASE.replace(/^http/, 'ws');
const HARVEST = process.argv.includes('--harvest');
// 认领菜地、播种、挂单会改动真实数据：只对本地跑；对线上默认只读，确实要写加 --allow-writes
const LOCAL = /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(BASE);
const WRITES = LOCAL || process.argv.includes('--allow-writes');
if (!WRITES) console.log('（线上只读：跳过菜地和集市，不占真实小镇的地）');
const results = [];
const check = (name, ok, info = '') => { results.push({ name, ok }); console.log(`${ok ? '✅' : '❌'} ${name}${info ? '  ' + info : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(path, { method = 'GET', body, token } = {}) {
  const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, j };
}

// 地图碰撞（与 shared/tmj.ts 的规则一致的最小实现，只用于测试里找路）
async function loadMap(slug) {
  const m = await (await fetch(`${BASE}/maps/${slug}/town.tmj`)).json();
  const n = m.width * m.height, collides = new Set(), blocked = new Uint8Array(n);
  for (const ts of m.tilesets) for (const t of ts.tiles ?? []) if ((t.properties ?? []).some((p) => p.name === 'collides' && p.value === true)) collides.add(ts.firstgid + t.id);
  const flat = (ls) => ls.flatMap((l) => (l.type === 'group' ? flat(l.layers) : [l]));
  for (const l of flat(m.layers)) if (l.type === 'tilelayer') l.data.forEach((g, i) => { if (collides.has(g & 0x1fffffff)) blocked[i] = 1; });
  return { cols: m.width, rows: m.height, tile: m.tilewidth, blocked };
}
function bfs(map, from, to) {
  const { cols, rows, blocked } = map, prev = new Map([[from, -1]]), q = [from];
  while (q.length) { const c = q.shift(); if (c === to) break; const x = c % cols, y = (c / cols) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const nx = x + dx, ny = y + dy, nc = ny * cols + nx; if (nx >= 0 && ny >= 0 && nx < cols && ny < rows && !blocked[nc] && !prev.has(nc)) { prev.set(nc, c); q.push(nc); } } }
  if (!prev.has(to)) return null; const p = []; for (let c = to; c !== -1; c = prev.get(c)) p.unshift(c); return p;
}

class Player {
  constructor(name, skin) { this.name = name; this.skin = skin; this.events = []; this.welcome = null; this.pos = null; }
  async login() { const r = await api('/api/session', { method: 'POST', body: { name: this.name, skin: this.skin } }); this.token = r.j.token; this.user = r.j.user; return r; }
  connect(slug, entry) {
    return new Promise((res, rej) => {
      this.ws = new WebSocket(`${WS}/ws/${slug}?token=${encodeURIComponent(this.token)}${entry ? '&entry=' + encodeURIComponent(entry) : ''}`);
      this.ws.onmessage = (m) => { const msg = JSON.parse(m.data); if (msg.t === 'welcome') { this.welcome = msg; this.pos = { ...msg.spawn }; res(msg); } else if (msg.t === 'b') this.events.push(...msg.e); else if (msg.t === 'err') { this.err = msg; rej(new Error(msg.code)); } };
      this.ws.onerror = () => rej(new Error('ws error'));
      setTimeout(() => rej(new Error('no welcome')), 15000);
    });
  }
  send(o) { this.ws.send(JSON.stringify(o)); }
  mv(x, y, m = 0, d = 0) { this.pos = { x, y, d }; this.send({ t: 'mv', x, y, d, m, vp: [x - 640, y - 400, x + 640, y + 400] }); }
  async waitFor(pred, ms = 3000) { const t = Date.now(); while (Date.now() - t < ms) { const e = this.events.find(pred); if (e) return e; await sleep(50); } return null; }
  async walkTo(map, tx, ty) { // 沿 BFS 路径走，速度约 160 px/s
    const T = map.tile, cell = (x, y) => ((y + 8) / T | 0) * map.cols + (x / T | 0);
    const path = bfs(map, cell(this.pos.x, this.pos.y), cell(tx, ty)); if (!path) return false;
    for (const c of path.slice(1)) { const nx = (c % map.cols) * T + 16, ny = ((c / map.cols) | 0) * T + 16 - 8;
      while (Math.abs(this.pos.x - nx) + Math.abs(this.pos.y - ny) > 0) { const dx = Math.sign(nx - this.pos.x) * Math.min(8, Math.abs(nx - this.pos.x)), dy = Math.sign(ny - this.pos.y) * Math.min(8, Math.abs(ny - this.pos.y)); this.mv(this.pos.x + dx, this.pos.y + dy, 1); await sleep(55); } }
    this.mv(this.pos.x, this.pos.y, 0); return true;
  }
}

const A = new Player('甲' + (Date.now() % 1000), 'a'), B = new Player('乙' + (Date.now() % 1000), 'b');
await A.login(); await B.login();
check('登录拿到令牌和新手包', !!A.token && !!B.token);
const wa = await A.connect('little-town');
check('甲进入小城镇收到 welcome', wa.slug === 'little-town' && wa.plots.length > 0, `地块 ${wa.plots.length}，出生 ${JSON.stringify(wa.spawn)}`);
A.mv(wa.spawn.x, wa.spawn.y);
const wb = await B.connect('little-town');
B.mv(wa.spawn.x + 20, wa.spawn.y);   // 站到甲旁边
const seeA = await B.waitFor((e) => e.k === 'j' && e.id === A.user.id);
const seeB = await A.waitFor((e) => e.k === 'j' && e.id === B.user.id);
check('乙看见甲、甲看见乙', !!seeA && !!seeB);
const gA = await A.waitFor((e) => e.k === 'g' && e.gid && e.members.length === 2, 4000);
check('两人靠近成组', !!gA, gA ? `组员 ${gA.members.map((m) => m.name).join('、')}` : '');
A.send({ t: 'chat', text: '你好呀', scope: 'town' });
check('全镇聊天送达', !!(await B.waitFor((e) => e.k === 'c' && e.text === '你好呀')));
A.send({ t: 'sig', to: B.user.id, data: { type: 'offer', sdp: 'x' } });
check('组内信令送达', !!(await B.waitFor((e) => e.k === 's' && e.from === A.user.id)));
// 超速：瞬移 2000px 应被纠正
A.mv(A.pos.x + 2000, A.pos.y);
check('瞬移被服务端纠正', !!(await A.waitFor((e) => e.k === 'x')));
const corr = A.events.filter((e) => e.k === 'x').at(-1); if (corr) A.pos = { x: corr.x, y: corr.y, d: 0 };

if (WRITES) {
// 菜地：走到最近的空地块，用金币买下、播种
const map = await loadMap('little-town');
const reach = async (pred) => {
  const list = wa.plots.filter(pred).sort((p, q) => Math.hypot(p.x - A.pos.x, p.y - A.pos.y) - Math.hypot(q.x - A.pos.x, q.y - A.pos.y));
  for (const p of list.slice(0, 6)) if (await A.walkTo(map, p.x + p.w / 2, p.y + p.h / 2)) return p;
  return null;
};
const plot = await reach((p) => p.kind === 'garden' && !p.owner);
check('走到地块', !!plot, plot ? plot.id : '没有走得到的地块');
if (plot) {
  const inv0 = (await api('/api/me', { token: A.token })).j.inventory ?? {};
  A.send({ t: 'plot', op: 'claim', plot: plot.id });
  const claimed = await A.waitFor((e) => e.k === 'p' && e.plot.id === plot.id && e.plot.owner === A.user.id);
  const inv1 = (await api('/api/me', { token: A.token })).j.inventory ?? {};
  check('买下菜地', !!claimed && inv1.coin === (inv0.coin ?? 0) - 30, `金币 ${inv0.coin} → ${inv1.coin} ${A.events.filter((e) => e.k === 'n').map((e) => e.text).join(' / ')}`);
  const plot2 = await reach((p) => p.kind === 'garden' && !p.owner && p.id !== plot.id);
  if (plot2) {
    const from = A.events.length;
    A.send({ t: 'plot', op: 'claim', plot: plot2.id });
    const note = await A.waitFor((e) => e.k === 'n' && A.events.indexOf(e) >= from);
    const stole = A.events.slice(from).some((e) => e.k === 'p' && e.plot.id === plot2.id && e.plot.owner);
    check('再买第二块菜地被拒', !!note && note.text.includes('只能有一块菜地') && !stole, note ? note.text : '没有通知');
  } else check('再买第二块菜地被拒', false, '走不到第二块菜地');
  // 新手 50 金币，买完菜地剩 20，不够 100 的建房地
  const lot = await reach((p) => p.kind === 'lot' && !p.owner);
  if (lot) {
    const from = A.events.length;
    A.send({ t: 'plot', op: 'claim', plot: lot.id });
    const note = await A.waitFor((e) => e.k === 'n' && A.events.indexOf(e) >= from);
    const stole = A.events.slice(from).some((e) => e.k === 'p' && e.plot.id === lot.id && e.plot.owner);
    check('金币不够买建房地', !!note && note.text.includes('金币不够') && !stole, note ? note.text : '没有通知');
  }
  if (!(await A.walkTo(map, plot.x + plot.w / 2, plot.y + plot.h / 2))) check('回到菜地', false, plot.id);
  A.send({ t: 'plot', op: 'plant', plot: plot.id, item: 'seed:tulip' });
  const planted = await A.waitFor((e) => e.k === 'p' && e.plot.id === plot.id && e.plot.crop === 'tulip');
  check('播种郁金香', !!planted);
  const me = await api('/api/me', { token: A.token });
  const inv = me.j.inventory ?? me.j.user?.inventory ?? {};
  check('种子扣掉 1 个', (inv['seed:tulip'] ?? 0) === 2, JSON.stringify(inv));
  if (HARVEST && planted) {
    await sleep(Math.max(0, planted.plot.readyAt - Date.now()) + 1500);
    A.send({ t: 'plot', op: 'harvest', plot: plot.id });
    await A.waitFor((e) => e.k === 'p' && e.plot.id === plot.id && !e.plot.crop, 5000);
    const me2 = await api('/api/me', { token: A.token });
    const inv2 = me2.j.inventory ?? {};
    check('收获郁金香（本镇特产，产量更高）', (inv2['crop:tulip'] ?? 0) >= 4, JSON.stringify(inv2));
    // 收购站：买菜地花了 30，剩 20 金币；卖光郁金香 → 20 + 数量×3
    const nT = inv2['crop:tulip'] ?? 0;
    check('买菜地后剩 20 金币', (inv2.coin ?? 0) === 20, JSON.stringify(inv2));
    const sold = await api('/api/station/sell', { method: 'POST', token: A.token, body: { item: 'crop:tulip', qty: nT } });
    check('收购站卖光郁金香', sold.status === 200 && sold.j.coins === nT * 3 && sold.j.inventory?.coin === 20 + nT * 3 && !sold.j.inventory?.['crop:tulip'], JSON.stringify(sold.j).slice(0, 200));
    const inv3 = (await api('/api/me', { token: A.token })).j.inventory ?? {};
    check('卖完金币 = 20 + 数量×3，郁金香归零', inv3.coin === 20 + nT * 3 && (inv3['crop:tulip'] ?? 0) === 0, JSON.stringify(inv3));
    const over = await api('/api/station/sell', { method: 'POST', token: A.token, body: { item: 'crop:tulip', qty: 1 } });
    check('没有郁金香再卖 → 409', over.status === 409, `${over.status} ${JSON.stringify(over.j)}`);
    const seed = await api('/api/station/sell', { method: 'POST', token: A.token, body: { item: 'seed:tulip', qty: 1 } });
    check('卖种子 → 400', seed.status === 400, `${seed.status} ${JSON.stringify(seed.j)}`);
  }
}

// 集市：甲挂单 1 胡萝卜种子 换 1 郁金香种子，乙接单
const off = await api('/api/market/offers', { method: 'POST', token: A.token, body: { give: 'seed:carrot', giveQty: 1, want: 'seed:tulip', wantQty: 1 } });
check('甲挂单', off.status < 300, JSON.stringify(off.j).slice(0, 160));
const offerId = off.j.offer?.id ?? off.j.id;
const take = await api(`/api/market/offers/${offerId}/take`, { method: 'POST', token: B.token });
check('乙接单', take.status < 300, JSON.stringify(take.j).slice(0, 160));
const ia = (await api('/api/me', { token: A.token })).j.inventory ?? {}, ib = (await api('/api/me', { token: B.token })).j.inventory ?? {};
check('成交后背包正确', ia['seed:carrot'] === 2 && ib['seed:carrot'] === 4 && ib['seed:tulip'] === 2, `甲 ${JSON.stringify(ia)} 乙 ${JSON.stringify(ib)}`);

// 建材：乙在小城镇买石头（本镇特产 4 金币一个）；金币不够、非建材都被拒
{
  const coin0 = ib.coin ?? 0;
  let from = B.events.length;
  B.send({ t: 'buy', item: 'mat:stone', qty: 3 });
  const bag = await B.waitFor((e) => e.k === 'bag' && B.events.indexOf(e) >= from);
  check('买 3 个石头（特产价 4）', !!bag && bag.inventory['mat:stone'] === 3 && bag.inventory.coin === coin0 - 12, JSON.stringify(bag?.inventory ?? null));
  from = B.events.length;
  B.send({ t: 'buy', item: 'mat:wood', qty: 99 });
  const poor = await B.waitFor((e) => e.k === 'n' && B.events.indexOf(e) >= from);
  check('金币不够买 99 个木头', !!poor && poor.text.includes('金币不够'), poor?.text ?? '没有通知');
  from = B.events.length;
  B.send({ t: 'buy', item: 'constructor', qty: 1 });
  const bad = await B.waitFor((e) => e.k === 'n' && B.events.indexOf(e) >= from);
  const ib2 = (await api('/api/me', { token: B.token })).j.inventory ?? {};
  check('非建材买不了、背包不变', !!bad && !B.events.slice(from).some((e) => e.k === 'bag') && ib2.coin === coin0 - 12 && !Object.hasOwn(ib2, 'constructor'), `${bad?.text} ${JSON.stringify(ib2)}`);
  from = B.events.length;
  B.send({ t: 'buy', item: 'seed:tulip', qty: 2 });
  const seeds = await B.waitFor((e) => e.k === 'bag' && B.events.indexOf(e) >= from);
  check('收购站买种子：扣金币、背包里多了种子', !!seeds && seeds.inventory['seed:tulip'] === (ib2['seed:tulip'] ?? 0) + 2 && seeds.inventory.coin === coin0 - 12 - 4, JSON.stringify(seeds?.inventory ?? null));
}

}

// 入口：乙去像素岛的 entry-1
B.ws.close();
const B2 = new Player(B.name, 'b'); B2.token = B.token; B2.user = B.user;
const wp = await B2.connect('pixel-island', 'entry-1');
check('从门进入像素岛的 entry-1', wp.slug === 'pixel-island', JSON.stringify(wp.spawn));
// 只有乙还在甲视野里时，甲才会收到离开事件（甲走远后乙早已不在视野里）
const lastSeen = A.events.filter((e) => (e.k === 'j' || e.k === 'l') && e.id === B.user.id).at(-1);
if (lastSeen?.k === 'j') check('甲看到乙离开', !!(await A.waitFor((e) => e.k === 'l' && e.id === B.user.id && e !== lastSeen && A.events.indexOf(e) > A.events.indexOf(lastSeen), 4000)));
else check('乙离开时已不在甲视野里（不推离开事件）', true);
A.ws.close(); B2.ws.close();
const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} 通过`);
process.exit(bad.length ? 1 : 0);

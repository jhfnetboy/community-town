#!/usr/bin/env node
// 盖房端到端测试（只对本地跑，会写数据）：买建房地、买建材、放方块、拆方块、碰撞、广播和重连。
//   node e2e/build.mjs [--base http://127.0.0.1:8787]
// 只用 Node 自带的 fetch 和 WebSocket。
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const BASE = arg('base', 'http://127.0.0.1:8787');
const WS = BASE.replace(/^http/, 'ws');
if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(BASE)) { console.log('盖房测试会买地、放方块：只对本地跑'); process.exit(2); }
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

const key = (x, y, z) => x | (z << 6) | (y << 12);
const footCell = (map, p) => (((p.y + 8) / map.tile) | 0) * map.cols + ((p.x / map.tile) | 0);
const centerOf = (map, i) => ({ x: (i % map.cols) * map.tile + 16, y: ((i / map.cols) | 0) * map.tile + 16 - 8 });
const since = (P, from, pred, ms) => P.waitFor((e) => P.events.indexOf(e) >= from && pred(e), ms);
const bag = async (P) => (await api('/api/me', { token: P.token })).j.inventory ?? {};
/** 发一条消息，等它带来的第一条通知或期望事件 */
async function act(P, msg, pred = () => false, ms = 3000) {
  const from = P.events.length; P.send(msg);
  return since(P, from, (e) => e.k === 'n' || pred(e), ms);
}

const tag = Date.now() % 1000;
const A = new Player('地主' + tag, 'a'), B = new Player('邻居' + tag, 'b');
const helpers = [new Player('帮手甲' + tag, 'c'), new Player('帮手乙' + tag, 'd')];
for (const P of [A, B, ...helpers]) await P.login();
// 凑钱：两个帮手各挂单「50 金币换 1 个胡萝卜种子」，地主接单 → 50 + 100 = 150 金币
for (const H of helpers) {
  const off = await api('/api/market/offers', { method: 'POST', token: H.token, body: { give: 'coin', giveQty: 50, want: 'seed:carrot', wantQty: 1 } });
  const take = await api(`/api/market/offers/${off.j.offer?.id ?? off.j.id}/take`, { method: 'POST', token: A.token });
  if (take.status >= 300) console.log('接单失败', off.status, JSON.stringify(off.j).slice(0, 120), take.status, JSON.stringify(take.j).slice(0, 120));
}
check('地主凑到 150 金币', (await bag(A)).coin === 150, JSON.stringify(await bag(A)));

const spec = await (await fetch(`${BASE}/maps/little-town/build.json`)).json();
const map = await loadMap('little-town');
const wa = await A.connect('little-town');
const wb = await B.connect('little-town');
check('欢迎包带方块表', Array.isArray(wa.blocks), `blocks ${JSON.stringify(wa.blocks)?.slice(0, 60)}`);
const lots = wa.plots.filter((p) => p.kind === 'lot' && !p.owner && spec.lots[p.id]);
let lot = null, mid = null;
for (const p of lots) {
  const col = spec.lots[p.id].cols.find((c) => (spec.cells[`${c[0]},${c[1]}`] ?? []).length) ;
  const cells = spec.cells[`${col[0]},${col[1]}`];
  const t = centerOf(map, cells[0]);
  if (await A.walkTo(map, t.x, t.y)) { lot = p; mid = col; break; }
}
check('走到一块建房地', !!lot, lot ? `${lot.id} 列 ${mid}` : '走不到');
if (!lot) process.exit(1);
const cols = spec.lots[lot.id].cols, h = mid[2];
const other = cols.filter((c) => c !== mid);

let r = await act(A, { t: 'plot', op: 'claim', plot: lot.id }, (e) => e.k === 'p' && e.plot.id === lot.id && e.plot.owner === A.user.id);
check('用 100 金币买下建房地', r?.k === 'p' || (await bag(A)).coin === 50, r?.text ?? '');
await sleep(200);
r = await act(A, { t: 'build', op: 'place', plot: lot.id, cell: key(mid[0], h, mid[1]), kind: 'house', style: 2 });
check('没建材放不了', r?.k === 'n' && r.text.includes('建材不够'), r?.text);
for (const [item, qty] of [['mat:wood', 2], ['mat:paper', 1], ['mat:stone', 5]]) {
  r = await act(A, { t: 'buy', item, qty }, (e) => e.k === 'bag');
  await sleep(150);
}
const inv1 = await bag(A);
check('买到建材（石头特产价 4，木头纸砖 8）', inv1['mat:wood'] === 2 && inv1['mat:paper'] === 1 && inv1['mat:stone'] === 5 && inv1.coin === 50 - 16 - 8 - 20, JSON.stringify(inv1));

// 在脚下那一列放房子：地主被推出新墙，邻居收到广播
const fromB = B.events.length, fromA = A.events.length;
A.send({ t: 'build', op: 'place', plot: lot.id, cell: key(mid[0], h, mid[1]), kind: 'house', style: 2 });
const bdA = await since(A, fromA, (e) => e.k === 'bd'), bdB = await since(B, fromB, (e) => e.k === 'bd');
check('放房子：全镇收到 bd', !!bdA && !!bdB && bdB.block.kind === 'house' && bdB.block.color === spec.lots[lot.id].color && bdB.block.style === 2, JSON.stringify(bdB?.block));
const shove = await since(A, fromA, (e) => e.k === 'x', 2000);
const blockedNow = new Set(spec.cells[`${mid[0]},${mid[1]}`]);
if (shove) A.pos = { x: shove.x, y: shove.y, d: 0 };
check('站在房子里的地主被推到可走格', !!shove && !blockedNow.has(footCell(map, A.pos)) && !map.blocked[footCell(map, A.pos)], shove ? `${shove.x},${shove.y}` : '没有推');
const inv2 = await bag(A);
check('房子扣 2 木头 1 纸砖', !inv2['mat:wood'] && !inv2['mat:paper'], JSON.stringify(inv2));
// 往房子里走：服务端纠正
const into = centerOf(map, [...blockedNow][0]);
const fx = A.events.length;
A.mv(into.x, into.y, 1);
check('走进房子被纠正', !!(await since(A, fx, (e) => e.k === 'x', 2000)));
const back = A.events.filter((e) => e.k === 'x').at(-1); if (back) A.pos = { x: back.x, y: back.y, d: 0 };

// 塔 + 上面一层墙；拆塔被拒（上面还有），先拆墙再拆塔
const c2 = other[0];
r = await act(A, { t: 'build', op: 'place', plot: lot.id, cell: key(c2[0], h, c2[1]), kind: 'tower' }, (e) => e.k === 'bd');
check('放塔（3 石头）', r?.k === 'bd', r?.text);
r = await act(A, { t: 'build', op: 'place', plot: lot.id, cell: key(c2[0], h + 2, c2[1]), kind: 'wall' });
check('悬空放不了', r?.k === 'n' && r.text.includes('放不了'), r?.text);
r = await act(A, { t: 'build', op: 'place', plot: lot.id, cell: key(c2[0], h + 1, c2[1]), kind: 'wall' }, (e) => e.k === 'bd');
check('塔上放墙（2 石头）', r?.k === 'bd', r?.text);
const wallSeq = r?.block?.seq ?? 0;
r = await act(A, { t: 'build', op: 'erase', plot: lot.id, cell: key(c2[0], h, c2[1]) });
check('下面那块拆不了', r?.k === 'n' && r.text.includes('上面还有'), r?.text);
r = await act(A, { t: 'build', op: 'erase', plot: lot.id, cell: key(c2[0], h + 1, c2[1]) }, (e) => e.k === 'bx');
check('拆墙：全镇收到 bx', r?.k === 'bx' && !!(await B.waitFor((e) => e.k === 'bx' && e.cell === key(c2[0], h + 1, c2[1]))), r?.text);
await sleep(200);
check('拆墙退 1 石头', (await bag(A))['mat:stone'] === 1, JSON.stringify(await bag(A)));
// 拆掉的是 seq 最大的那块；再放一块，序号不能复用它的
r = await act(A, { t: 'build', op: 'place', plot: lot.id, cell: key(c2[0], h + 1, c2[1]), kind: 'stairs' }, (e) => e.k === 'bd');
check('拆掉最上面一块后，新方块的 seq 不复用', r?.k === 'bd' && r.block.seq > wallSeq, `wall ${wallSeq} → ${r?.block?.seq}`);
r = await act(A, { t: 'build', op: 'place', plot: lot.id, cell: key(cols[0][0] === c2[0] && cols[0][1] === c2[1] ? cols[1][0] : cols[0][0], 40, cols[0][1]), kind: 'fence' });
check('越过高度上限放不了', r?.k === 'n', r?.text);

// 邻居不能动别人的地；不是建房地也不行
if (await B.walkTo(map, A.pos.x, A.pos.y)) {
  r = await act(B, { t: 'build', op: 'place', plot: lot.id, cell: key(other[1][0], h, other[1][1]), kind: 'fence' });
  check('别人的地放不了', r?.k === 'n' && r.text.includes('不是你的'), r?.text);
} else check('别人的地放不了', false, '邻居走不过去');
r = await act(A, { t: 'build', op: 'place', plot: 'constructor', cell: 0, kind: 'house' });
check('不存在的地放不了', r?.k === 'n', r?.text);

// 重连：方块表按 seq 回来（房子 + 塔 + 楼梯）
A.ws.close();
const A2 = new Player(A.name, 'a'); A2.token = A.token; A2.user = A.user;
const w2 = await A2.connect('little-town');
const mine = w2.blocks.filter((b) => b.plot === lot.id);
check('重连后方块还在（房子、塔、楼梯）', mine.length === 3 && mine.map((b) => b.kind).join() === 'house,tower,stairs' && mine[0].seq < mine[1].seq && mine[1].seq < mine[2].seq, JSON.stringify(mine));
A2.ws.close(); B.ws.close();
// 没有 build.json 的小镇（像素岛）不能盖房
const B3 = new Player(B.name, 'b'); B3.token = B.token; B3.user = B.user;
const wp = await B3.connect('pixel-island');
const pLot = wp.plots.find((p) => p.kind === 'lot');
r = await act(B3, { t: 'build', op: 'place', plot: pLot?.id ?? 'plot-1', cell: 0, kind: 'fence' });
check('没有 build.json 的小镇不能盖房', r?.k === 'n' && r.text.includes('还不能盖房'), r?.text);
B3.ws.close();
const bad = results.filter((x) => !x.ok);
console.log(`\n${results.length - bad.length}/${results.length} 通过`);
process.exit(bad.length ? 1 : 0);

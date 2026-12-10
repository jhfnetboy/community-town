#!/usr/bin/env node
// 社区流程端到端测试：申请 → 管理员批准 → 用社区密钥建镇 → 上传地图 → 进镇 → 两个社区小镇之间开门并接受。
//   ADMIN_TOKEN=... node e2e/community.mjs [--base http://127.0.0.1:8787]
// 会在目标环境里留下测试社区和小镇，只建议对本地 wrangler dev 跑。
import fs from 'node:fs';
import path from 'node:path';
const here = path.dirname(new URL(import.meta.url).pathname);
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const BASE = arg('base', 'http://127.0.0.1:8787');
const ADMIN = process.env.ADMIN_TOKEN;
if (!ADMIN) { console.error('需要环境变量 ADMIN_TOKEN'); process.exit(2); }
const results = [];
const check = (name, ok, info = '') => { results.push({ name, ok }); console.log(`${ok ? '✅' : '❌'} ${name}${info ? '  ' + info : ''}`); };
async function call(p, { method = 'GET', body, headers = {}, raw } = {}) {
  const r = await fetch(BASE + p, { method, headers: { ...(raw ? {} : { 'content-type': 'application/json' }), ...headers }, body: raw ?? (body ? JSON.stringify(body) : undefined) });
  return { status: r.status, j: await r.json().catch(() => ({})) };
}
const tag = Date.now().toString(36);

const app = await call('/api/applications', { method: 'POST', body: { name: '测试社区' + tag, contact: 'test@example.com', note: '端到端测试' } });
check('提交申请', app.status === 201, JSON.stringify(app.j).slice(0, 120));
const appId = app.j.id ?? app.j.application?.id;
const bad = await call(`/api/applications/${appId}/approve`, { method: 'POST', headers: { authorization: 'Bearer wrong-token-xxxxxxxx' } });
check('错误管理员令牌被拒', bad.status === 401);
const ok = await call(`/api/applications/${appId}/approve`, { method: 'POST', headers: { authorization: `Bearer ${ADMIN}` } });
const key = ok.j.apiKey ?? ok.j.key ?? ok.j.community?.apiKey;
check('管理员批准，拿到社区密钥', ok.status < 300 && typeof key === 'string', Object.keys(ok.j).join(','));
const K = { 'x-api-key': key };

const slugs = ['ct' + tag + 'a', 'ct' + tag + 'b'];
for (const slug of slugs) {
  const t = await call('/api/towns', { method: 'POST', headers: K, body: { slug, name: '测试镇' + slug.slice(-1), specialty: 'seed:rose' } });
  check(`建镇 ${slug}`, t.status === 201, JSON.stringify(t.j).slice(0, 120));
}
const dup = await call('/api/towns', { method: 'POST', headers: K, body: { slug: slugs[0], name: '重复', specialty: 'seed:rose' } });
check('重复代号被拒', dup.status === 409);

const dir = path.join(here, '../dist/public/maps/pixel-island');
for (const slug of slugs) for (const f of fs.readdirSync(dir)) {
  const r = await call(`/api/towns/${slug}/files/${f}`, { method: 'PUT', headers: K, raw: fs.readFileSync(path.join(dir, f)) });
  if (r.status >= 300) check(`上传 ${slug}/${f}`, false, JSON.stringify(r.j));
}
const evil = await call(`/api/towns/${slugs[0]}/files/town.tmj`, { method: 'PUT', headers: K, raw: Buffer.from('{"not":"a map"}') });
check('坏地图被拒', evil.status === 400, JSON.stringify(evil.j).slice(0, 100));
const trav = await call(`/api/towns/${slugs[0]}/files/..%2F..%2Fx.png`, { method: 'PUT', headers: K, raw: Buffer.from('x') });
check('路径穿越被拒', trav.status === 400);
const served = await fetch(`${BASE}/maps/${slugs[0]}/town.tmj`);
check('上传的地图可访问', served.ok && (await served.json()).layers?.length > 0);

const s = await call('/api/session', { method: 'POST', body: { name: '访客', skin: 'c' } });
const events = [];
let ws;
const welcome = await new Promise((res) => {
  ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/ws/${slugs[0]}?token=${encodeURIComponent(s.j.token)}`);
  ws.onmessage = (m) => { const o = JSON.parse(m.data); if (o.t === 'welcome' || o.t === 'err') res(o); else if (o.t === 'b') events.push(...o.e); };
  ws.onerror = () => res(null); setTimeout(() => res(null), 15000);
});
check('能进入新建的小镇', welcome?.t === 'welcome' && welcome.slug === slugs[0], welcome ? `地块 ${welcome.plots.length}` : '没有响应');

// ── 管理员释放地块：先在出生点旁认领一块（像素岛地图的菜地贴着出生点），再由管理员恢复成无主 ──
const waitEv = async (pred, ms = 3000) => { const t = Date.now(); while (Date.now() - t < ms) { const e = events.find(pred); if (e) return e; await new Promise((r) => setTimeout(r, 50)); } return null; };
const uid = s.j.user.id;
ws.send(JSON.stringify({ t: 'mv', x: welcome.spawn.x, y: welcome.spawn.y, d: 0, m: 0, vp: [0, 0, 2000, 2000] }));
let mine = null;
for (const p of welcome.plots.filter((q) => q.kind === 'garden')) {
  ws.send(JSON.stringify({ t: 'plot', op: 'claim', plot: p.id }));
  mine = await waitEv((e) => e.k === 'p' && e.plot.id === p.id && e.plot.owner === uid, 1500);
  if (mine) break;
}
check('访客在出生点旁认领到一块地', !!mine, mine ? mine.plot.id : '一块都没认领到');
if (mine) {
  const pid = mine.plot.id, rel = (tok, slug = slugs[0], id = pid) => call(`/api/admin/towns/${slug}/plots/${id}/release`, { method: 'POST', headers: { authorization: `Bearer ${tok}` } });
  check('释放地块：错误的管理员令牌被拒', (await rel('wrong-token-xxxxxxxxxxxxxxxx')).status === 401);
  check('释放地块：没有令牌被拒', (await call(`/api/admin/towns/${slugs[0]}/plots/${pid}/release`, { method: 'POST' })).status === 401);
  const r1 = await rel(ADMIN);
  check('管理员释放地块', r1.status === 200 && r1.j.released === true && r1.j.plot?.owner === null, JSON.stringify(r1.j).slice(0, 120));
  check('在线的人收到地块变成无主', !!(await waitEv((e) => e.k === 'p' && e.plot.id === pid && e.plot.owner === null)));
  const r2 = await rel(ADMIN);
  check('再释放一次：没有变化（released=false）', r2.status === 200 && r2.j.released === false);
  check('释放不存在的地块：404', (await rel(ADMIN, slugs[0], 'no-such-plot')).status === 404);
  check('释放不存在的小镇里的地：404', (await rel(ADMIN, 'zz' + tag, pid)).status === 404);
  check('地块编号不合法：400', (await rel(ADMIN, slugs[0], 'a%20b')).status === 400);
  // 同一人买地花了 30，剩下 20，不够再买。换一个仍有 50 金币的新用户。
  const s2 = await call('/api/session', { method: 'POST', body: { name: '访客乙', skin: 'd' } });
  const uid2 = s2.j.user?.id;
  const ws2 = new WebSocket(`${BASE.replace(/^http/, 'ws')}/ws/${slugs[0]}?token=${encodeURIComponent(s2.j.token)}`);
  const joined = await new Promise((res) => {
    ws2.onmessage = (m) => { const o = JSON.parse(m.data); if (o.t === 'welcome' || o.t === 'err') res(o); };
    ws2.onerror = () => res(null); setTimeout(() => res(null), 15000);
  });
  if (joined?.t === 'welcome') {
    ws2.send(JSON.stringify({ t: 'mv', x: joined.spawn.x, y: joined.spawn.y, d: 0, m: 0, vp: [0, 0, 2000, 2000] }));
    ws2.send(JSON.stringify({ t: 'plot', op: 'claim', plot: pid }));
  }
  check('释放后能重新认领', !!(await waitEv((e) => e.k === 'p' && e.plot.id === pid && e.plot.owner === uid2 && events.indexOf(e) > events.findIndex((x) => x.k === 'p' && x.plot.id === pid && x.plot.owner === null))));
  ws2.close();
}
ws.close();

const door = await call('/api/doors', { method: 'POST', headers: K, body: { fromSlug: slugs[0], toSlug: slugs[1], entry: 'entry-1' } });
check('申请开门', door.status === 201, JSON.stringify(door.j).slice(0, 120));
const doorId = door.j.id ?? door.j.door?.id;
const acc = await call(`/api/doors/${doorId}/accept`, { method: 'POST', headers: K });
check('接受开门', acc.status < 300, JSON.stringify(acc.j).slice(0, 120));
const detail = await call(`/api/towns/${slugs[0]}`);
check('小镇详情里有这扇门', JSON.stringify(detail.j.doors ?? []).includes(slugs[1]));
const list = await call('/api/towns');
check('新小镇出现在小镇列表', slugs.every((sl) => list.j.towns.some((t) => t.slug === sl)));

// ── 游客注册限流：同一 IP 每小时最多新建 30 个游客；本地用 CF-Connecting-IP 模拟（每次跑用新的随机 IP）──
const ip = `10.${(Date.now() >> 16) & 255}.${(Date.now() >> 8) & 255}.${Date.now() & 255}`;
const newGuest = (n, h = {}) => call('/api/session', { method: 'POST', headers: { 'cf-connecting-ip': ip, ...h }, body: { name: `限${n}`, skin: 'a' } });
let first = null, allOk = true;
for (let i = 0; i < 30; i++) { const r = await newGuest(i); allOk &&= r.status === 200; first ??= r.j; }
check('同一 IP 一小时内新建 30 个游客都成功', allOk);
const over = await newGuest(31);
check('第 31 个新游客被限流 → 429', over.status === 429, `${over.status} ${JSON.stringify(over.j)}`);
const again = await newGuest(0, { authorization: `Bearer ${first?.token}` });
check('已有账号从同一 IP 重新登录不受限', again.status === 200 && again.j.user?.id === first?.user?.id, `${again.status}`);
const other = await call('/api/session', { method: 'POST', headers: { 'cf-connecting-ip': ip + '1' }, body: { name: '别处', skin: 'a' } });
check('别的 IP 不受影响', other.status === 200, `${other.status}`);
// 本地 wrangler dev 把 CF-Connecting-IP 设成 127.0.0.1：本地连建 31 个都不应被挡（否则 e2e 跑几轮就失败）
let localOk = true;
for (let i = 0; i < 31; i++) localOk &&= (await call('/api/session', { method: 'POST', body: { name: `本地${i}`, skin: 'a' } })).status === 200;
check('本地（127.0.0.1）新建游客不受限', localOk);

const badN = results.filter((r) => !r.ok);
console.log(`\n${results.length - badN.length}/${results.length} 通过`);
process.exit(badN.length ? 1 : 0);

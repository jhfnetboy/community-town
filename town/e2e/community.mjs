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
const welcome = await new Promise((res) => {
  const ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/ws/${slugs[0]}?token=${encodeURIComponent(s.j.token)}`);
  ws.onmessage = (m) => { const o = JSON.parse(m.data); if (o.t === 'welcome' || o.t === 'err') { ws.close(); res(o); } };
  ws.onerror = () => res(null); setTimeout(() => res(null), 15000);
});
check('能进入新建的小镇', welcome?.t === 'welcome' && welcome.slug === slugs[0], welcome ? `地块 ${welcome.plots.length}` : '没有响应');

const door = await call('/api/doors', { method: 'POST', headers: K, body: { fromSlug: slugs[0], toSlug: slugs[1], entry: 'entry-1' } });
check('申请开门', door.status === 201, JSON.stringify(door.j).slice(0, 120));
const doorId = door.j.id ?? door.j.door?.id;
const acc = await call(`/api/doors/${doorId}/accept`, { method: 'POST', headers: K });
check('接受开门', acc.status < 300, JSON.stringify(acc.j).slice(0, 120));
const detail = await call(`/api/towns/${slugs[0]}`);
check('小镇详情里有这扇门', JSON.stringify(detail.j.doors ?? []).includes(slugs[1]));
const list = await call('/api/towns');
check('新小镇出现在小镇列表', slugs.every((sl) => list.j.towns.some((t) => t.slug === sl)));

const badN = results.filter((r) => !r.ok);
console.log(`\n${results.length - badN.length}/${results.length} 通过`);
process.exit(badN.length ? 1 : 0);

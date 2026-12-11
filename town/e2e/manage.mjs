#!/usr/bin/env node
// 管理后台 /api/manage/* 的端到端测试，只对本地跑（会建用户、社区申请）。worker 这样启动：
//   npx wrangler dev --config worker/wrangler.jsonc --port 8794 --ip 127.0.0.1 --local-upstream 127.0.0.1:8794 \
//     --var PASSPORT_ISSUER:http://127.0.0.1:9912 --var SECRET:<s> --var ADMIN_UIDS:<uuid1>,<uuid2> --var ADMIN_TOKEN:<t>
//   node e2e/manage.mjs --base http://127.0.0.1:8794 --secret <s> --admin-uids <uuid1>,<uuid2> [--issuer-port 9912]
// uuid1 会绑 Passport 当平台管理员；uuid2 永远只是游客，用来测「在名单里但没登录」。
// 社区申请按 IP 限流（本地也限），同一份本地数据一小时内只能跑几轮；反复跑就换个 --persist-to 目录。
import { randomUUID } from 'node:crypto';
import { signTestSession, startFakePassport } from './lib/fake-passport.mjs';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const BASE = arg('base', 'http://127.0.0.1:8794');
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(BASE)) { console.log('后台测试会写数据：只对本地跑'); process.exit(2); }
const SECRET = arg('secret');
const [ADMIN_UID, GUEST_ADMIN_UID] = (arg('admin-uids') ?? '').split(',');
if (!SECRET || !ADMIN_UID || !GUEST_ADMIN_UID) { console.log('要 --secret 和 --admin-uids <uid1>,<uid2>（和 worker 启动时的 SECRET、ADMIN_UIDS 一致）'); process.exit(2); }

const results = [];
const check = (name, ok, info = '') => { results.push({ name, ok }); console.log(`${ok ? '✅' : '❌'} ${name}${info ? '  ' + info : ''}`); };
const call = async (path, { token, method = 'GET', body, query } = {}) => {
  const r = await fetch(BASE + path + (query ?? ''), {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
const guest = async (name) => (await call('/api/session', { method: 'POST', body: { name, skin: 'a' } })).data;
const run = Date.now();
const passport = await startFakePassport(Number(arg('issuer-port', '9912')));

try {
  // 平台管理员：uid 固定（ADMIN_UIDS），先当游客，再绑 Passport
  const adminGuest = signTestSession(SECRET, ADMIN_UID, 'Platform admin');
  await call('/api/session', { method: 'POST', token: adminGuest, body: { name: 'Platform admin', skin: 'a' } });
  check('没有令牌：401', (await call('/api/manage/me')).status === 401);
  const guestAdmin = signTestSession(SECRET, GUEST_ADMIN_UID, 'Guest admin');
  await call('/api/session', { method: 'POST', token: guestAdmin, body: { name: 'Guest admin', skin: 'a' } });
  const unlinked = await call('/api/manage/me', { token: guestAdmin });
  check('在管理员名单里但没登录 Passport：403', unlinked.status === 403 && /Passport/.test(unlinked.data.error?.message ?? ''), JSON.stringify(unlinked.data));
  // 管理员用固定身份：同一份本地数据反复跑时，第二次登录回到同一个用户
  const admin = (await passport.login(BASE, `admin-${ADMIN_UID}`, adminGuest))?.token;
  check('平台管理员登录 Passport 后 uid 不变', !!admin && (await call('/api/me', { token: admin })).data.user?.id === ADMIN_UID);
  const me = await call('/api/manage/me', { token: admin });
  check('平台管理员 /manage/me', me.status === 200 && me.data.platform === true && me.data.uid === ADMIN_UID, JSON.stringify(me.data));
  check('令牌放在 URL 里不算数：401', (await call('/api/manage/me', { query: `?token=${encodeURIComponent(admin)}` })).status === 401);

  // 普通用户：登录了也进不了后台
  const bobGuest = await guest('Bob');
  const bob = (await passport.login(BASE, `bob-${run}`, bobGuest.token))?.token;
  check('普通用户（已登录 Passport）进后台：403', (await call('/api/manage/me', { token: bob })).status === 403);

  // 社区申请：列表、批准、拒绝、不能重复处理
  const a1 = (await call('/api/applications', { method: 'POST', body: { name: `Garden club ${run}`, contact: 'x@example.com', note: 'e2e' } })).data;
  const a2 = (await call('/api/applications', { method: 'POST', body: { name: `Spam ${run}`, contact: 'y@example.com', note: 'e2e' } })).data;
  const apps = await call('/api/manage/applications', { token: admin });
  check('平台管理员看到社区申请', apps.status === 200 && [a1.id, a2.id].every((id) => apps.data.applications.some((x) => x.id === id && x.status === 'pending')));
  const ok1 = await call(`/api/manage/applications/${a1.id}/approve`, { token: admin, method: 'POST' });
  check('批准申请：建社区、返回一次性 API key', ok1.status === 200 && typeof ok1.data.apiKey === 'string' && ok1.data.apiKey.length >= 32, JSON.stringify({ ...ok1.data, apiKey: ok1.data.apiKey ? '…' : null }));
  const cid = ok1.data.communityId;
  const no2 = await call(`/api/manage/applications/${a2.id}/reject`, { token: admin, method: 'POST' });
  check('拒绝申请', no2.status === 200 && no2.data.status === 'rejected');
  check('已拒绝的不能再批准：409', (await call(`/api/manage/applications/${a2.id}/approve`, { token: admin, method: 'POST' })).status === 409);
  check('已批准的不能再拒绝：409', (await call(`/api/manage/applications/${a1.id}/reject`, { token: admin, method: 'POST' })).status === 409);

  // 指派社区管理员
  const carol = await guest('Carol');
  const addGuest = await call(`/api/manage/communities/${cid}/admins`, { token: admin, method: 'POST', body: { uid: carol.user.id } });
  check('没登录 Passport 的用户不能被指派：409', addGuest.status === 409, JSON.stringify(addGuest.data));
  const bobId = bobGuest.user.id;
  const add = await call(`/api/manage/communities/${cid}/admins`, { token: admin, method: 'POST', body: { uid: bobId } });
  check('平台管理员指派 Bob 为社区管理员', add.status === 200 && add.data.uid === bobId && add.data.name === 'Bob', JSON.stringify(add.data));
  check('重复指派不报错', (await call(`/api/manage/communities/${cid}/admins`, { token: admin, method: 'POST', body: { uid: bobId } })).status === 200);
  check('指派不存在的社区：404', (await call(`/api/manage/communities/${randomUUID()}/admins`, { token: admin, method: 'POST', body: { uid: bobId } })).status === 404);
  const bobMe = await call('/api/manage/me', { token: bob });
  check('Bob 进后台：社区管理员、不是平台管理员', bobMe.status === 200 && bobMe.data.platform === false && bobMe.data.communities.some((c) => c.id === cid), JSON.stringify(bobMe.data));
  const all = await call('/api/manage/communities', { token: admin });
  check('平台管理员看到社区和它的管理员', all.data.communities?.some((c) => c.id === cid && c.admins.some((x) => x.uid === bobId)));
  const mine = await call('/api/manage/communities', { token: bob });
  check('社区管理员只看到自己的社区', mine.status === 200 && mine.data.communities.length >= 1 && mine.data.communities.every((c) => c.id === cid || c.admins.some((x) => x.uid === bobId)), JSON.stringify(mine.data.communities.map((c) => c.id)));
  check('社区管理员不能看社区申请：403', (await call('/api/manage/applications', { token: bob })).status === 403);
  check('社区管理员不能批准申请：403', (await call(`/api/manage/applications/${a2.id}/approve`, { token: bob, method: 'POST' })).status === 403);
  check('社区管理员不能指派管理员：403', (await call(`/api/manage/communities/${cid}/admins`, { token: bob, method: 'POST', body: { uid: bobId } })).status === 403);

  // 撤销
  const rm = await call(`/api/manage/communities/${cid}/admins/${bobId}/remove`, { token: admin, method: 'POST' });
  check('撤销 Bob 的社区管理员', rm.status === 200 && rm.data.removed === true);
  check('撤销后 Bob 进不了后台：403', (await call('/api/manage/me', { token: bob })).status === 403);
  check('没有的接口：404', (await call('/api/manage/nope', { token: admin })).status === 404);
} finally {
  passport.close();
}
const bad = results.filter((x) => !x.ok);
console.log(`\n${results.length - bad.length}/${results.length} 通过`);
process.exit(bad.length ? 1 : 0);

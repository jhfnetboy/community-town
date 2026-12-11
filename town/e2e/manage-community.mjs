#!/usr/bin/env node
// 社区管理员四项权限（小镇/地块/门/API key）的端到端测试，只对本地跑。worker 这样启动：
//   npx wrangler dev --config worker/wrangler.jsonc --port 8797 --ip 127.0.0.1 --local-upstream 127.0.0.1:8797 \
//     --var PASSPORT_ISSUER:http://127.0.0.1:9913 --var SECRET:<s> --var ADMIN_UIDS:<uuid1>,<uuid2> --var ADMIN_TOKEN:<t> --persist-to <新目录>
//   node e2e/manage-community.mjs --base http://127.0.0.1:8797 --secret <s> --admin-uids <uuid1>,<uuid2> [--issuer-port 9913]
// 社区申请按 IP 限流（本地也限），每次跑都换一个新的 --persist-to 目录。
import { signTestSession, startFakePassport } from './lib/fake-passport.mjs';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const BASE = arg('base', 'http://127.0.0.1:8797');
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(BASE)) { console.log('后台测试会写数据：只对本地跑'); process.exit(2); }
const SECRET = arg('secret');
const [ADMIN_UID] = (arg('admin-uids') ?? '').split(',');
if (!SECRET || !ADMIN_UID) { console.log('要 --secret 和 --admin-uids <uid1>,<uid2>'); process.exit(2); }

const results = [];
const check = (name, ok, info = '') => { results.push({ name, ok }); console.log(`${ok ? '✅' : '❌'} ${name}${info ? '  ' + info : ''}`); };
const call = async (path, { token, key, method = 'GET', body, raw } = {}) => {
  const r = await fetch(BASE + path, {
    method,
    headers: { ...(raw ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(key ? { 'X-Api-Key': key } : {}) },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
const guest = async (name) => (await call('/api/session', { method: 'POST', body: { name, skin: 'a' } })).data;
const run = Date.now();
const tag = run.toString(36);
const passport = await startFakePassport(Number(arg('issuer-port', '9913')));
const sub = (a) => a.towns.map((t) => t.slug);

// 最小地图：一块菜地、一块建房地
const MAP = JSON.stringify({
  width: 4, height: 4, tilewidth: 32, tileheight: 32, tilesets: [],
  layers: [
    { name: 'ground', type: 'tilelayer', width: 4, height: 4, data: new Array(16).fill(0) },
    { name: 'plots', type: 'objectgroup', objects: [
      { id: 1, name: 'g1', x: 0, y: 0, width: 32, height: 32, properties: [{ name: 'kind', value: 'garden' }] },
      { id: 2, name: 'l1', x: 64, y: 0, width: 64, height: 64, properties: [{ name: 'kind', value: 'lot' }] },
    ] },
  ],
});

try {
  const adminGuest = signTestSession(SECRET, ADMIN_UID, 'Platform admin');
  await call('/api/session', { method: 'POST', token: adminGuest, body: { name: 'Platform admin', skin: 'a' } });
  const admin = (await passport.login(BASE, `admin-${ADMIN_UID}`, adminGuest))?.token;
  check('平台管理员登录', !!admin && (await call('/api/manage/me', { token: admin })).data.platform === true);

  // 两个社区，各一个管理员
  const mkCommunity = async (label) => {
    const app = (await call('/api/applications', { method: 'POST', body: { name: `${label} ${run}`, contact: 'x@example.com', note: 'e2e' } })).data;
    const ok = (await call(`/api/manage/applications/${app.id}/approve`, { token: admin, method: 'POST' })).data;
    const g = await guest(`${label}-adm`);
    const token = (await passport.login(BASE, `${label}-${run}`, g.token))?.token;
    await call(`/api/manage/communities/${ok.communityId}/admins`, { token: admin, method: 'POST', body: { uid: g.user.id } });
    return { id: ok.communityId, key: ok.apiKey, token };
  };
  const A = await mkCommunity('Alpha');
  const B = await mkCommunity('Beta');
  check('两个社区建好、管理员能进后台', !!A.id && !!B.id && (await call('/api/manage/me', { token: A.token })).data.platform === false);

  const slugA = `ta-${tag}`, slugB = `tb-${tag}`;
  const tA = await call('/api/towns', { method: 'POST', key: A.key, body: { slug: slugA, name: 'Alpha town', specialty: 'tulip' } });
  const tB = await call('/api/towns', { method: 'POST', key: B.key, body: { slug: slugB, name: 'Beta town', specialty: 'tulip' } });
  check('两个社区各建一个小镇', tA.status === 201 && tB.status === 201, JSON.stringify([tA.data, tB.data]));
  const up = await call(`/api/towns/${slugA}/files/town.tmj`, { method: 'PUT', key: A.key, raw: MAP });
  check('给 Alpha 小镇上传最小地图', up.status === 200, JSON.stringify(up.data));

  // ───── 1. 小镇列表 ─────
  const pAll = await call('/api/manage/towns', { token: admin });
  const slugs = pAll.data.towns?.map((t) => t.slug) ?? [];
  check('平台管理员看到全部小镇（含内置）', pAll.status === 200 && ['little-town', 'pixel-island', 'paper-island', slugA, slugB].every((s) => slugs.includes(s)), slugs.join(','));
  const pix = pAll.data.towns?.find((t) => t.slug === 'pixel-island');
  check('内置小镇 builtin=true、communityId=null；社区小镇相反', pix?.builtin === true && pix?.communityId === null && pAll.data.towns.find((t) => t.slug === slugA)?.builtin === false && pAll.data.towns.find((t) => t.slug === slugA)?.communityId === A.id);
  const aList = await call('/api/manage/towns', { token: A.token });
  check('社区管理员只看到自己社区的小镇', aList.status === 200 && JSON.stringify(sub(aList.data)) === JSON.stringify([slugA]), JSON.stringify(aList.data));

  // ───── 2. 地块 ─────
  const pPlots = await call('/api/manage/towns/pixel-island/plots', { token: admin });
  check('平台管理员看内置小镇地块', pPlots.status === 200 && Array.isArray(pPlots.data.plots) && pPlots.data.plots.length > 0 && ['id', 'kind', 'owner', 'ownerName', 'crop', 'blocks'].every((k) => k in pPlots.data.plots[0]), JSON.stringify(pPlots.data).slice(0, 200));
  check('不存在的小镇：404', (await call('/api/manage/towns/nope-town/plots', { token: admin })).status === 404);
  const aPlots = await call(`/api/manage/towns/${slugA}/plots`, { token: A.token });
  check('社区管理员看自己小镇的地块', aPlots.status === 200 && aPlots.data.plots?.length === 2 && aPlots.data.plots.some((p) => p.id === 'l1' && p.kind === 'lot' && p.owner === null && p.blocks === 0), JSON.stringify(aPlots.data));
  check('社区管理员看内置小镇地块：403', (await call('/api/manage/towns/pixel-island/plots', { token: A.token })).status === 403);
  check('社区管理员看别的社区小镇地块：403', (await call(`/api/manage/towns/${slugB}/plots`, { token: A.token })).status === 403);
  const rel = await call('/api/manage/towns/pixel-island/plots/no-such-plot/release', { token: admin, method: 'POST' });
  check('释放不存在的地块：404', rel.status === 404, JSON.stringify(rel.data));
  const relOk = await call(`/api/manage/towns/${slugA}/plots/l1/release`, { token: A.token, method: 'POST' });
  check('社区管理员释放自己小镇的无主地：released=false 也算成功', relOk.status === 200 && relOk.data.released === false && relOk.data.plot?.id === 'l1', JSON.stringify(relOk.data));
  check('社区管理员释放别的社区的地块：403', (await call(`/api/manage/towns/${slugB}/plots/l1/release`, { token: A.token, method: 'POST' })).status === 403);
  check('社区管理员释放内置小镇的地块：403', (await call('/api/manage/towns/pixel-island/plots/plot-1/release', { token: A.token, method: 'POST' })).status === 403);
  const pPlot = pPlots.data.plots?.[0];
  const pRel = await call(`/api/manage/towns/pixel-island/plots/${pPlot?.id}/release`, { token: admin, method: 'POST' });
  check('平台管理员释放内置小镇的地块（无主，released:false）', pRel.status === 200 && typeof pRel.data.released === 'boolean' && pRel.data.plot?.id === pPlot?.id, JSON.stringify(pRel.data).slice(0, 160));

  // ───── 3. 改小镇 ─────
  const upd = await call(`/api/manage/towns/${slugA}`, { token: A.token, method: 'POST', body: { name: 'Alpha renamed', specialty: 'carrot' } });
  check('社区管理员改自己小镇的名字和特产', upd.status === 200 && upd.data.name === 'Alpha renamed' && upd.data.specialty === 'seed:carrot' && upd.data.slug === slugA && upd.data.builtin === false, JSON.stringify(upd.data));
  const pub = await call(`/api/towns/${slugA}`);
  check('公开接口读到新值', pub.status === 200 && pub.data.name === 'Alpha renamed' && pub.data.specialty === 'seed:carrot', JSON.stringify(pub.data));
  const listed = (await call('/api/towns')).data.towns?.find((t) => t.slug === slugA);
  check('小镇列表读到新值', listed?.name === 'Alpha renamed');
  check('只改名字也行', (await call(`/api/manage/towns/${slugA}`, { token: A.token, method: 'POST', body: { name: 'Alpha 2' } })).data.specialty === 'seed:carrot');
  check('什么都不给：400', (await call(`/api/manage/towns/${slugA}`, { token: A.token, method: 'POST', body: {} })).status === 400);
  check('名字太长：400', (await call(`/api/manage/towns/${slugA}`, { token: A.token, method: 'POST', body: { name: 'x'.repeat(41) } })).status === 400);
  check('特产不是作物：400', (await call(`/api/manage/towns/${slugA}`, { token: A.token, method: 'POST', body: { specialty: 'rock' } })).status === 400);
  check('改别的社区的小镇：403', (await call(`/api/manage/towns/${slugB}`, { token: A.token, method: 'POST', body: { name: 'hijack' } })).status === 403);
  check('别人的小镇名字没被改', (await call(`/api/towns/${slugB}`)).data.name === 'Beta town');
  check('社区管理员改内置小镇：403', (await call('/api/manage/towns/pixel-island', { token: A.token, method: 'POST', body: { name: 'hijack' } })).status === 403);
  const bi = await call('/api/manage/towns/pixel-island', { token: admin, method: 'POST', body: { name: 'hijack' } });
  check('平台管理员改内置小镇：409', bi.status === 409 && /内置小镇不能在这里改/.test(bi.data.error?.message ?? ''), JSON.stringify(bi.data));
  check('平台管理员改社区小镇', (await call(`/api/manage/towns/${slugB}`, { token: admin, method: 'POST', body: { name: 'Beta by platform' } })).data.name === 'Beta by platform');
  check('改不存在的小镇：404', (await call('/api/manage/towns/nope-town', { token: admin, method: 'POST', body: { name: 'x' } })).status === 404);

  // ───── 4. 门 ─────
  const d1 = await call('/api/doors', { method: 'POST', key: B.key, body: { fromSlug: slugB, toSlug: slugA, entry: 'gate' } });
  const d2 = await call('/api/doors', { method: 'POST', key: B.key, body: { fromSlug: slugB, toSlug: 'pixel-island', entry: 'pier' } });
  check('Beta 申请两扇门：到 Alpha、到内置小镇', d1.status === 201 && d2.status === 201, JSON.stringify([d1.data, d2.data]));
  const aDoors = await call('/api/manage/doors', { token: A.token });
  check('Alpha 管理员看到指向自己小镇的门，看不到去内置小镇的门', aDoors.status === 200 && aDoors.data.doors.some((d) => d.id === d1.data.id && d.status === 'pending') && !aDoors.data.doors.some((d) => d.id === d2.data.id), JSON.stringify(aDoors.data));
  const pDoors = await call('/api/manage/doors', { token: admin });
  check('平台管理员看到全部门', [d1.data.id, d2.data.id].every((id) => pDoors.data.doors?.some((d) => d.id === id)));
  check('发起方（Beta）管理员也看到这扇门', (await call('/api/manage/doors', { token: B.token })).data.doors?.some((d) => d.id === d1.data.id));
  check('另一社区的管理员不能接受：403', (await call(`/api/manage/doors/${d1.data.id}/accept`, { token: B.token, method: 'POST' })).status === 403);
  check('Beta 管理员不能接受去内置小镇的门：403', (await call(`/api/manage/doors/${d2.data.id}/accept`, { token: B.token, method: 'POST' })).status === 403);
  check('Alpha 管理员不能接受去内置小镇的门：403', (await call(`/api/manage/doors/${d2.data.id}/accept`, { token: A.token, method: 'POST' })).status === 403);
  const acc = await call(`/api/manage/doors/${d1.data.id}/accept`, { token: A.token, method: 'POST' });
  check('本社区管理员接受', acc.status === 200 && acc.data.status === 'open' && acc.data.id === d1.data.id, JSON.stringify(acc.data));
  check('重复接受：409', (await call(`/api/manage/doors/${d1.data.id}/accept`, { token: A.token, method: 'POST' })).status === 409);
  const accP = await call(`/api/manage/doors/${d2.data.id}/accept`, { token: admin, method: 'POST' });
  check('平台管理员接受去内置小镇的门', accP.status === 200 && accP.data.status === 'open', JSON.stringify(accP.data));
  check('接受不存在的门：404', (await call(`/api/manage/doors/${crypto.randomUUID()}/accept`, { token: admin, method: 'POST' })).status === 404);

  // ───── 5. 重置 API key ─────
  check('重置前旧 key 能用', (await call('/api/towns', { method: 'POST', key: A.key, body: { slug: `a2-${tag}`, name: 'Alpha two', specialty: 'tulip' } })).status === 201);
  check('社区管理员不能重置别的社区的 key：403', (await call(`/api/manage/communities/${B.id}/rotate-key`, { token: A.token, method: 'POST' })).status === 403);
  check('别人的 key 没失效', (await call('/api/towns', { method: 'POST', key: B.key, body: { slug: `b2-${tag}`, name: 'Beta two', specialty: 'tulip' } })).status === 201);
  const rot = await call(`/api/manage/communities/${A.id}/rotate-key`, { token: A.token, method: 'POST' });
  check('重置自己社区的 key', rot.status === 200 && rot.data.communityId === A.id && typeof rot.data.apiKey === 'string' && rot.data.apiKey.length >= 32 && rot.data.apiKey !== A.key);
  const oldUse = await call('/api/towns', { method: 'POST', key: A.key, body: { slug: `a3-${tag}`, name: 'Alpha three', specialty: 'tulip' } });
  check('旧 key 立即作废：401/403', oldUse.status === 401 || oldUse.status === 403, String(oldUse.status));
  check('新 key 能用', (await call('/api/towns', { method: 'POST', key: rot.data.apiKey, body: { slug: `a4-${tag}`, name: 'Alpha four', specialty: 'tulip' } })).status === 201);
  check('平台管理员可以重置任何社区的 key', (await call(`/api/manage/communities/${B.id}/rotate-key`, { token: admin, method: 'POST' })).status === 200);
  check('重置不存在的社区：404', (await call(`/api/manage/communities/${crypto.randomUUID()}/rotate-key`, { token: admin, method: 'POST' })).status === 404);

  // ───── 没有令牌 ─────
  for (const p of ['/api/manage/towns', '/api/manage/doors', `/api/manage/towns/${slugA}/plots`]) check(`没有令牌 ${p}：401`, (await call(p)).status === 401);
} finally {
  passport.close();
}
const bad = results.filter((x) => !x.ok);
console.log(`\n${results.length - bad.length}/${results.length} 通过`);
process.exit(bad.length ? 1 : 0);

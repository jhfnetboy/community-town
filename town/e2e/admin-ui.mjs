#!/usr/bin/env node
// 管理后台页面 /admin 的浏览器端到端测试，只对本地跑（会建用户、批准申请）。worker 启动方式同 e2e/manage.mjs：
//   node e2e/admin-ui.mjs --base http://127.0.0.1:8798 --secret <s> --admin-uids <uuid1>,<uuid2> [--issuer-port 9914]
// 需要 playwright（用 experiments/papercraft/island-bake 里装的那份）。社区申请按 IP 限流，反复跑就换 --persist-to 目录。
import path from 'node:path';
import { createRequire } from 'node:module';
import { signTestSession, startFakePassport } from './lib/fake-passport.mjs';

const here = path.dirname(new URL(import.meta.url).pathname);
const { chromium } = createRequire(path.join(here, '../../experiments/papercraft/island-bake/package.json'))('playwright');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const BASE = arg('base', 'http://127.0.0.1:8798');
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(BASE)) { console.log('后台测试会写数据：只对本地跑'); process.exit(2); }
const SECRET = arg('secret');
const [ADMIN_UID] = (arg('admin-uids') ?? '').split(',');
if (!SECRET || !ADMIN_UID) { console.log('要 --secret 和 --admin-uids'); process.exit(2); }

const results = [];
const check = (name, ok, info = '') => { results.push({ name, ok }); console.log(`${ok ? '✅' : '❌'} ${name}${info ? '  ' + info : ''}`); };
const call = async (p, { token, method = 'GET', body } = {}) => {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
const run = Date.now();
const passport = await startFakePassport(Number(arg('issuer-port', '9914')));
const browser = await chromium.launch({ headless: true });
/** 开一个带着会话的页面（会话写进 localStorage，和回调页写法一致） */
async function pageAs(session) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  page.on('dialog', (d) => void d.accept()); // confirm() 一律点确定
  await page.goto(`${BASE}/?lang=en`);
  if (session) await page.evaluate((s) => localStorage.setItem('ct.session', JSON.stringify(s)), session);
  return page;
}
const text = (page, sel) => page.locator(sel).first().textContent({ timeout: 10000 }).catch(() => null);

try {
  // 准备：平台管理员（固定 uid，绑 Passport）、Bob（已绑 Passport 的普通用户）、Carol（纯游客）
  const adminGuest = signTestSession(SECRET, ADMIN_UID, 'Platform admin');
  await call('/api/session', { method: 'POST', token: adminGuest, body: { name: 'Platform admin', skin: 'a' } });
  const admin = await passport.login(BASE, `admin-${ADMIN_UID}`, adminGuest);
  const bobGuest = (await call('/api/session', { method: 'POST', body: { name: 'Bob', skin: 'a' } })).data;
  const bob = await passport.login(BASE, `bob-${run}`, bobGuest.token);
  const carol = (await call('/api/session', { method: 'POST', body: { name: 'Carol', skin: 'a' } })).data;
  const appName = `UI club ${run}`;
  await call('/api/applications', { method: 'POST', body: { name: appName, contact: 'ui@example.com', note: 'e2e' } });

  // 1. 纯游客进 /admin：显示原因和登录按钮
  const pc = await pageAs({ token: carol.token, user: carol.user });
  await pc.goto(`${BASE}/admin?lang=en`);
  const gateMsg = await text(pc, 'main.home p');
  const gateBtn = await pc.locator('main.home button:has-text("Sign in")').count();
  check('游客进 /admin：显示要先登录 Passport、有登录按钮', /Passport/.test(gateMsg ?? '') && gateBtn === 1, gateMsg);

  // 2. 平台管理员：首页 footer 有后台入口、who-card 显示用户 ID
  const pa = await pageAs({ token: admin.token, user: admin.user });
  await pa.goto(`${BASE}/?lang=en`);
  await pa.waitForSelector('footer a[href="/admin"]', { timeout: 10000 }).catch(() => null);
  check('平台管理员首页：footer 有「管理后台」入口', await pa.locator('footer a[href="/admin"]').count() === 1);
  check('已登录用户首页：显示自己的用户 ID', (await text(pa, '.who-id code.uid')) === ADMIN_UID);

  // 3. 后台：申请区块、批准后显示一次性 key
  await pa.goto(`${BASE}/admin?lang=en`);
  const item = pa.locator('.admin-item', { hasText: appName });
  await item.waitFor({ timeout: 10000 }).catch(() => null);
  check('平台管理员后台看到待处理申请', await item.count() === 1);
  await item.locator('button:has-text("Approve")').click().catch(() => null);
  await pa.waitForSelector('text=You will not see it again', { timeout: 10000 }).catch(() => null);
  const keyShown = await pa.locator('text=You will not see it again').count();
  const apiKey = (await pa.locator('code').allTextContents()).find((s) => /^[0-9a-f]{64}$/.test(s.trim()))?.trim();
  check('批准后显示一次性 API key', keyShown >= 1 && !!apiKey, apiKey ? 'key …' : 'no key');

  // 4. 用 key 建一个社区小镇；在后台指派 Bob 为社区管理员
  const slug = `ui-${String(run).slice(-6)}`;
  const town = await fetch(`${BASE}/api/towns`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Api-Key': apiKey ?? '' }, body: JSON.stringify({ slug, name: 'UI Town', specialty: 'carrot' }) });
  check('用后台给出的 key 能建小镇', town.status === 201, String(town.status));
  await pa.reload();
  const comm = pa.locator('.admin-item', { hasText: slug }).filter({ has: pa.locator('.admin-uid-input') });
  await comm.waitFor({ timeout: 10000 }).catch(() => null);
  await comm.locator('.admin-uid-input').fill(bob.user.id).catch(() => null);
  await comm.locator('button:has-text("Assign admin")').click().catch(() => null);
  await pa.waitForFunction((id) => [...document.querySelectorAll('code.uid')].some((c) => c.textContent === id), bob.user.id, { timeout: 10000 }).catch(() => null);
  check('后台按用户 ID 指派 Bob 为社区管理员', (await call('/api/manage/me', { token: bob.token })).status === 200);
  // 平台管理员自己不管任何社区，也能在「社区」区块里重置任何社区的 key
  await pa.locator('.admin-item', { hasText: appName }).locator('button:has-text("Reset API key")').waitFor({ timeout: 10000 }).catch(() => null);
  check('平台管理员能看到每个社区的「重置 API key」', await pa.locator('.admin-item', { hasText: appName }).locator('button:has-text("Reset API key")').count() === 1);

  // 5. 内置小镇展开后看到地块表
  const pix = pa.locator('details.admin-town[data-slug="pixel-island"]');
  await pix.locator('summary').click().catch(() => null);
  await pix.locator('tr').nth(1).waitFor({ timeout: 15000 }).catch(() => null);
  check('展开内置小镇 pixel-island 看到地块表', await pix.locator('tr').count() > 1, String(await pix.locator('tr').count()));

  // 6. Bob（社区管理员）：没有申请区块；只看到自己的小镇；改名；重置 key
  const pb = await pageAs({ token: bob.token, user: bob.user });
  await pb.goto(`${BASE}/admin?lang=en`);
  await pb.waitForSelector(`details.admin-town[data-slug="${slug}"]`, { timeout: 10000 }).catch(() => null);
  const bobTowns = await pb.locator('details.admin-town').evaluateAll((els) => els.map((e) => e.dataset.slug));
  check('社区管理员：看不到申请区块、只看到自己的小镇', await pb.locator('text=Community applications').count() === 0 && bobTowns.length === 1 && bobTowns[0] === slug, JSON.stringify(bobTowns));
  const mine = pb.locator(`details.admin-town[data-slug="${slug}"]`);
  await mine.locator('summary').click().catch(() => null);
  await mine.locator('.admin-edit input').fill('Renamed UI Town').catch(() => null);
  await mine.locator('.admin-edit button:has-text("Save")').click().catch(() => null);
  await pb.waitForTimeout(1500);
  check('社区管理员在后台改小镇名字', (await call(`/api/towns/${slug}`)).data.name === 'Renamed UI Town');
  await pb.locator('button:has-text("Reset API key")').first().click().catch(() => null);
  await pb.waitForSelector('text=You will not see it again', { timeout: 10000 }).catch(() => null);
  const newKey = (await pb.locator('code').allTextContents()).find((s) => /^[0-9a-f]{64}$/.test(s.trim()))?.trim();
  const oldKeyUse = await fetch(`${BASE}/api/towns`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Api-Key': apiKey ?? '' }, body: JSON.stringify({ slug: `${slug}-x`, name: 'X', specialty: 'carrot' }) });
  check('后台重置 key：显示新 key，旧 key 作废', !!newKey && newKey !== apiKey && oldKeyUse.status >= 400, `${oldKeyUse.status}`);
} finally {
  await browser.close();
  passport.close();
}
const bad = results.filter((x) => !x.ok);
console.log(`\n${results.length - bad.length}/${results.length} 通过`);
process.exit(bad.length ? 1 : 0);

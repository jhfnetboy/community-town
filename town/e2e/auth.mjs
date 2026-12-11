#!/usr/bin/env node
// Passport（OIDC）登录的端到端测试，只对本地跑：自带一个假的 OIDC 发行方（Ed25519 签 id_token，
// 校验 PKCE，授权码只能用一次），town worker 要指向它启动：
//   npx wrangler dev --config worker/wrangler.jsonc --port 8787 --ip 127.0.0.1 --local-upstream 127.0.0.1:8787 --var PASSPORT_ISSUER:http://127.0.0.1:9911
// （--local-upstream：wrangler.jsonc 有自定义域名路由，不加时本地请求的 host 会被改写成 town.aastar.io，回调地址就错了）
//   node e2e/auth.mjs [--base http://127.0.0.1:8787] [--issuer-port 9911]
import http from 'node:http';
import { createHash, randomUUID, webcrypto } from 'node:crypto';
import path from 'node:path';
import { createRequire } from 'node:module';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const BASE = arg('base', 'http://127.0.0.1:8787');
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(BASE)) { console.log('登录测试会建用户：只对本地跑'); process.exit(2); }
const PORT = Number(arg('issuer-port', '9911'));
const ISS = `http://127.0.0.1:${PORT}`;
const CLIENT = 'community-town-web';
const results = [];
const check = (name, ok, info = '') => { results.push({ name, ok }); console.log(`${ok ? '✅' : '❌'} ${name}${info ? '  ' + info : ''}`); };
const b64u = (b) => Buffer.from(b).toString('base64url');

// ───────────── 假发行方 ─────────────
let kp = await webcrypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
let pub = await webcrypto.subtle.exportKey('jwk', kp.publicKey);
const other = await webcrypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
// 每次运行换一个 kid：worker 会缓存 JWKS，kid 不变时上一轮的公钥会被拿来验这一轮的签名
let KID = `k-${randomUUID()}`;
/** 换一把新密钥和新 kid（模拟发行方轮换密钥） */
async function rotateKey() {
  kp = await webcrypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  pub = await webcrypto.subtle.exportKey('jwk', kp.publicKey);
  KID = `k-${randomUUID()}`;
}
const codes = new Map(); // code → { challenge, nonce, redirect, sub }
/** 下一次授权登录成谁；tamper 用来造坏令牌 */
let nextSub = 'alice';
let tamper = null;

async function idToken(sub, nonce) {
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: ISS, aud: CLIENT, sub, nonce, iat: now, exp: now + 600 };
  if (tamper === 'aud') claims.aud = 'pilothouse-macos';
  if (tamper === 'nonce') claims.nonce = 'wrong';
  const h = b64u(JSON.stringify({ alg: 'EdDSA', kid: KID }));
  const p = b64u(JSON.stringify(claims));
  const key = tamper === 'key' ? other.privateKey : kp.privateKey;
  const s = b64u(new Uint8Array(await webcrypto.subtle.sign({ name: 'Ed25519' }, key, Buffer.from(`${h}.${p}`))));
  return `${h}.${p}.${s}`;
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, ISS);
  const send = (status, body, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', ...headers }); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
  if (u.pathname === '/.well-known/openid-configuration') {
    return send(200, { issuer: ISS, authorization_endpoint: `${ISS}/authorize`, token_endpoint: `${ISS}/token`, jwks_uri: `${ISS}/jwks` });
  }
  if (u.pathname === '/jwks') return send(200, { keys: [{ ...pub, kid: KID, alg: 'EdDSA', use: 'sig' }] });
  if (u.pathname === '/authorize') {
    const q = Object.fromEntries(u.searchParams);
    if (q.client_id !== CLIENT || q.response_type !== 'code' || q.code_challenge_method !== 'S256' || !q.code_challenge) return send(400, { error: 'invalid_request' });
    const code = randomUUID();
    codes.set(code, { challenge: q.code_challenge, nonce: q.nonce, redirect: q.redirect_uri, sub: nextSub });
    const back = new URL(q.redirect_uri);
    back.searchParams.set('code', code); back.searchParams.set('state', q.state); back.searchParams.set('iss', ISS);
    res.writeHead(302, { Location: back.href }); return res.end();
  }
  if (u.pathname === '/token' && req.method === 'POST') {
    let raw = ''; for await (const c of req) raw += c;
    const f = Object.fromEntries(new URLSearchParams(raw));
    const c = codes.get(f.code);
    codes.delete(f.code); // 只能用一次
    if (!c || f.client_id !== CLIENT || f.redirect_uri !== c.redirect || f.grant_type !== 'authorization_code') return send(400, { error: 'invalid_grant' });
    if (createHash('sha256').update(f.code_verifier ?? '').digest('base64url') !== c.challenge) return send(400, { error: 'invalid_grant', error_description: 'pkce' });
    return send(200, { id_token: await idToken(c.sub, c.nonce), token_type: 'Bearer' });
  }
  send(404, { error: 'not_found' });
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

// ───────────── 浏览器一侧的流程（用 fetch 模拟，手动带 cookie） ─────────────
const api = async (path, { method = 'GET', body, token } = {}) => {
  const r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})), headers: r.headers };
};
const guest = async (name) => (await api('/api/session', { method: 'POST', body: { name, skin: 'a' } })).data;

/** 走一遍登录：start → 发行方 authorize → 回调。返回回调页解析出的会话（失败为 null）和状态码。 */
async function login({ token, ret = '/t/little-town', mutateCookie, mutateCallback } = {}) {
  const st = await api('/api/auth/start', { method: 'POST', body: { return: ret }, token });
  if (st.status !== 200) return { status: st.status, data: st.data };
  let cookie = (st.headers.get('set-cookie') ?? '').split(';')[0];
  if (mutateCookie) cookie = mutateCookie(cookie);
  const a = await fetch(st.data.url, { redirect: 'manual' });
  let cb = a.headers.get('location');
  if (mutateCallback) cb = mutateCallback(cb);
  const r = await fetch(cb, { headers: cookie ? { Cookie: cookie } : {}, redirect: 'manual' });
  const html = await r.text();
  const m = /var d=(\{.*?\});\n/.exec(html);
  const d = m ? JSON.parse(m[1]) : null;
  return { status: r.status, d, setCookie: r.headers.get('set-cookie'), authorizeUrl: st.data.url, callback: cb, cookie };
}

try {
  // 1. 游客首次登录：绑定这个游客
  const g = await guest('游客甲');
  nextSub = `alice-${Date.now()}`;
  const first = await login({ token: g.token });
  check('首次登录绑定浏览器里的游客（uid 不变）', first.status === 200 && first.d?.session?.user?.id === g.user.id, JSON.stringify(first.d?.session?.user));
  check('回调页回到原页面，清掉登录状态 cookie', first.d?.ret === '/t/little-town' && /Max-Age=0/.test(first.setCookie ?? ''), first.setCookie);
  const au = new URL(first.authorizeUrl ?? 'http://invalid/');
  check('授权地址带 PKCE S256、只要 openid、回调是本站 /auth/callback', au.searchParams.get('code_challenge_method') === 'S256'
    && au.searchParams.get('scope') === 'openid' && au.searchParams.get('redirect_uri') === `${BASE}/auth/callback`, au.search);
  const me = await api('/api/me', { token: first.d?.session?.token });
  check('/api/me 显示已绑定', me.data.linked === true && me.data.user?.id === g.user.id, JSON.stringify({ linked: me.data.linked }));
  const meGuest = await api('/api/me', { token: (await guest('游客丙')).token });
  check('没绑定的游客 linked 为 false', meGuest.data.linked === false);

  // 2. 同一个身份换个浏览器（另一个游客）登录：还是原来的用户，不绑新游客
  const h = await guest('游客乙');
  const again = await login({ token: h.token });
  check('同一身份再登录：回到原用户，不绑新的游客', again.d?.session?.user?.id === g.user.id, `${again.d?.session?.user?.id} vs ${g.user.id}`);

  // 3. 另一个身份拿已绑过的游客登录：不能抢走这个游客，新建用户
  nextSub = `bob-${Date.now()}`;
  const steal = await login({ token: g.token });
  const newId = steal.d?.session?.user?.id;
  check('已绑过的游客不能再被别的身份绑走（新建用户）', !!newId && newId !== g.user.id, newId);
  const bag = await api('/api/me', { token: steal.d.session.token });
  check('新建的用户拿到新手包（50 金币）', bag.data.inventory?.coin === 50, JSON.stringify(bag.data.inventory));

  // 4. 没有游客直接登录：新建用户
  nextSub = `carol-${Date.now()}`;
  const bare = await login({});
  check('没有游客时登录：新建用户', bare.status === 200 && !!bare.d?.session?.user?.id && bare.d.session.user.id !== g.user.id);

  // 5. 各种坏情况
  nextSub = `dave-${Date.now()}`;
  const noCookie = await login({ token: g.token, mutateCookie: () => '' });
  check('没有登录状态 cookie：失败', noCookie.status === 400 && !noCookie.d?.session);
  const forged = await login({ token: g.token, mutateCookie: (c) => c.replace(/=(.)/, (_, x) => `=${x === 'e' ? 'f' : 'e'}`) }); // 改载荷第一个字符（签名末位含填充位，改了可能不变）
  check('登录状态 cookie 被改过：失败', forged.status === 400 && !forged.d?.session);
  const badState = await login({ token: g.token, mutateCallback: (cb) => { const u = new URL(cb); u.searchParams.set('state', 'x'); return u.href; } });
  check('state 对不上：失败', badState.status === 400 && !badState.d?.session);
  const badIss = await login({ token: g.token, mutateCallback: (cb) => { const u = new URL(cb); u.searchParams.set('iss', 'https://evil.example'); return u.href; } });
  check('回调带的 iss 不是我们的发行方：失败', badIss.status === 400 && !badIss.d?.session);
  for (const kind of ['aud', 'nonce', 'key']) {
    tamper = kind;
    const t = await login({ token: g.token });
    check(`id_token ${kind === 'key' ? '用别的密钥签' : kind + ' 不对'}：失败`, t.status === 400 && !t.d?.session);
  }
  tamper = null;
  // 授权码重放：同一个回调地址（同一个 code）再请求一次
  const ok = await login({ token: g.token });
  const replay = await fetch(ok.callback, { headers: { Cookie: ok.cookie }, redirect: 'manual' });
  check('同一个授权码不能用第二次', ok.status === 200 && replay.status === 400);
  // 6. 只接受本站发起的 JSON 请求；令牌只从 Authorization 头取
  const raw = (headers, path = '/api/auth/start') => fetch(BASE + path, { method: 'POST', headers, body: '{}' }).then((r) => r.status);
  check('外站 Origin 发起登录被拒（403）', await raw({ 'Content-Type': 'application/json', Origin: 'https://evil.example' }) === 403);
  check('text/plain 发起登录被拒（403）', await raw({ 'Content-Type': 'text/plain' }) === 403);
  check('本站 Origin 的 JSON 请求可以发起', await raw({ 'Content-Type': 'application/json', Origin: new URL(BASE).origin }) === 200);
  const urlTok = await guest('游客丁');
  nextSub = `erin-${Date.now()}`;
  const st = await fetch(`${BASE}/api/auth/start?token=${encodeURIComponent(urlTok.token)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  const ck = (st.headers.get('set-cookie') ?? '').split(';')[0];
  const cb = (await fetch((await st.json()).url, { redirect: 'manual' })).headers.get('location');
  const html = await (await fetch(cb, { headers: { Cookie: ck } })).text();
  const viaUrl = JSON.parse(/var d=(\{.*?\});\n/.exec(html)?.[1] ?? 'null');
  check('URL 里的令牌不算数（不绑这个游客，新建用户）', !!viaUrl?.session?.user?.id && viaUrl.session.user.id !== urlTok.user.id, viaUrl?.session?.user?.id);

  // 7. 发行方轮换密钥：worker 缓存的 JWKS 里没有新 kid，要刷新一次再验
  await rotateKey();
  nextSub = `frank-${Date.now()}`;
  const rotated = await login({ token: (await guest('游客戊')).token });
  check('发行方换了密钥后还能登录（刷新 JWKS）', rotated.status === 200 && !!rotated.d?.session, String(rotated.status));

  const evilRet = await login({ token: g.token, ret: '//evil.example/x' });
  check('回跳地址是外站时改回首页', evilRet.d?.ret === '/', evilRet.d?.ret);
  // 8. 真浏览器：首页起名成游客 → 点「登录」→ 发行方 → 回到首页，显示已登录、uid 不变
  const here = path.dirname(new URL(import.meta.url).pathname);
  const { chromium } = createRequire(path.join(here, '../../experiments/papercraft/island-bake/package.json'))('playwright');
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(`${BASE}/?lang=en`);
    await page.fill('.name-input', 'Web guest');
    await page.click('.who-card .btn.big');
    await page.waitForSelector('.who-card .who-account button', { timeout: 10000 });
    const before = await page.evaluate(() => JSON.parse(localStorage.getItem('ct.session')).user.id);
    nextSub = `web-${Date.now()}`;
    await Promise.all([page.waitForURL(`${BASE}/`, { timeout: 15000 }), page.click('.who-card .who-account button')]);
    await page.waitForSelector('.who-card .who-account .dim', { timeout: 10000 });
    const after = await page.evaluate(() => ({ id: JSON.parse(localStorage.getItem('ct.session')).user.id, text: document.querySelector('.who-account')?.textContent }));
    check('浏览器里点登录：回到首页、显示已登录、还是原来的游客', after.id === before && /Signed in/.test(after.text ?? ''), JSON.stringify({ before, after }));
    // 已登录的人「换个名字」：只改名，uid 不变、仍是已登录
    await page.click('.who-card button:has-text("Change name")');
    // 改名框没出现（比如退化成清会话）时记失败、接着往下测，不让超时把整轮打断
    if (await page.waitForSelector('.who-card .rename .name-input', { timeout: 5000 }).then(() => true, () => false)) {
      await page.fill('.who-card .rename .name-input', 'Renamed');
      await page.click('.who-card .rename .btn.big');
      await page.waitForSelector('.who-card .who-account .dim', { timeout: 10000 });
    }
    const renamed = await page.evaluate(() => ({ s: JSON.parse(localStorage.getItem('ct.session') ?? 'null') ?? { user: {} }, shown: document.querySelector('.who-card b')?.textContent }));
    check('已登录的人换名字：只改名，uid 不变、仍显示已登录', renamed.s.user.id === before && renamed.s.user.name === 'Renamed' && renamed.shown === 'Renamed', JSON.stringify(renamed));
    // 退出登录：本机忘掉会话，回到起名表单；再点「已有账号」登录，拿回同一个用户（名字是改过的）
    await page.click('.who-card button:has-text("Sign out")');
    const out = await page.evaluate(() => ({ s: localStorage.getItem('ct.session'), form: !!document.querySelector('.who-card .name-input') }));
    check('退出登录：本机没有会话、回到起名表单', out.s === null && out.form, JSON.stringify(out));
    await Promise.all([page.waitForURL(`${BASE}/`, { timeout: 15000 }), page.click('text=Already have an iDoris account? Sign in')]);
    await page.waitForSelector('.who-card .who-account .dim', { timeout: 10000 });
    const back = await page.evaluate(() => JSON.parse(localStorage.getItem('ct.session')).user);
    check('退出后再登录：回到同一个用户（保留改过的名字）', back.id === before && back.name === 'Renamed', JSON.stringify(back));
    const page2 = await browser.newPage();
    await page2.goto(`${BASE}/?lang=en`);
    await Promise.all([page2.waitForURL(`${BASE}/`, { timeout: 15000 }), page2.click('text=Already have an iDoris account? Sign in')]);
    await page2.waitForFunction(() => !!localStorage.getItem('ct.session'), null, { timeout: 10000 });
    const other = await page2.evaluate(() => JSON.parse(localStorage.getItem('ct.session')).user.id);
    check('新页面没起名直接登录同一账号：拿回同一个用户', other === before, `${other} vs ${before}`);
    // 小镇里的顶栏：已登录的显示「已登录」；新游客显示「登录」按钮
    await page2.goto(`${BASE}/t/pixel-island?lang=en`);
    const linkedTop = await page2.waitForSelector('.topbar .tb-account .dim', { timeout: 20000 }).then((e) => e.textContent()).catch(() => null);
    const page3 = await browser.newPage();
    await page3.goto(`${BASE}/?lang=en`);
    await page3.fill('.name-input', 'Web guest 2');
    await page3.click('.who-card .btn.big');
    await page3.waitForSelector('.who-card .who-account button', { timeout: 10000 });
    await page3.goto(`${BASE}/t/pixel-island?lang=en`);
    const guestTop = await page3.waitForSelector('.topbar .tb-account button', { timeout: 20000 }).then((e) => e.textContent()).catch(() => null);
    await Promise.all([page2.waitForURL(`${BASE}/`, { timeout: 15000 }), page2.click('.topbar .tb-account button:has-text("Sign out")')]);
    const topOut = await page2.evaluate(() => localStorage.getItem('ct.session'));
    check('小镇顶栏退出登录：回首页、本机没有会话', topOut === null, String(topOut));
    check('小镇顶栏：已登录显示「已登录」，游客显示「登录」按钮', /Signed in/.test(linkedTop ?? '') && /Sign in/.test(guestTop ?? ''), JSON.stringify({ linkedTop, guestTop }));
  } finally { await browser.close(); }
} finally {
  server.close();
}
const bad = results.filter((x) => !x.ok);
console.log(`\n${results.length - bad.length}/${results.length} 通过`);
process.exit(bad.length ? 1 : 0);

// e2e 用的假 iDoris Passport（OIDC 发行方）：Ed25519 签 id_token、校验 PKCE、授权码只能用一次。
// worker 要用 --var PASSPORT_ISSUER:http://127.0.0.1:<port> 和 --local-upstream 启动。
import http from 'node:http';
import { createHash, createHmac, randomUUID, webcrypto } from 'node:crypto';

const CLIENT = 'community-town-web';
const b64u = (b) => Buffer.from(b).toString('base64url');

export async function startFakePassport(port) {
  const iss = `http://127.0.0.1:${port}`;
  const kp = await webcrypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const pub = await webcrypto.subtle.exportKey('jwk', kp.publicKey);
  const kid = `k-${randomUUID()}`; // 每次运行换 kid：worker 会缓存 JWKS
  const codes = new Map();
  let nextSub = 'nobody';

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, iss);
    const send = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (u.pathname === '/.well-known/openid-configuration') {
      return send(200, { issuer: iss, authorization_endpoint: `${iss}/authorize`, token_endpoint: `${iss}/token`, jwks_uri: `${iss}/jwks` });
    }
    if (u.pathname === '/jwks') return send(200, { keys: [{ ...pub, kid, alg: 'EdDSA', use: 'sig' }] });
    if (u.pathname === '/authorize') {
      const q = Object.fromEntries(u.searchParams);
      if (q.client_id !== CLIENT || q.code_challenge_method !== 'S256') return send(400, { error: 'invalid_request' });
      const code = randomUUID();
      codes.set(code, { challenge: q.code_challenge, nonce: q.nonce, redirect: q.redirect_uri, sub: nextSub });
      const back = new URL(q.redirect_uri);
      back.searchParams.set('code', code); back.searchParams.set('state', q.state); back.searchParams.set('iss', iss);
      res.writeHead(302, { Location: back.href }); return res.end();
    }
    if (u.pathname === '/token' && req.method === 'POST') {
      let raw = ''; for await (const c of req) raw += c;
      const f = Object.fromEntries(new URLSearchParams(raw));
      const c = codes.get(f.code); codes.delete(f.code);
      if (!c || f.redirect_uri !== c.redirect) return send(400, { error: 'invalid_grant' });
      if (createHash('sha256').update(f.code_verifier ?? '').digest('base64url') !== c.challenge) return send(400, { error: 'invalid_grant' });
      const now = Math.floor(Date.now() / 1000);
      const h = b64u(JSON.stringify({ alg: 'EdDSA', kid }));
      const p = b64u(JSON.stringify({ iss, aud: CLIENT, sub: c.sub, nonce: c.nonce, iat: now, exp: now + 600 }));
      const s = b64u(new Uint8Array(await webcrypto.subtle.sign({ name: 'Ed25519' }, kp.privateKey, Buffer.from(`${h}.${p}`))));
      return send(200, { id_token: `${h}.${p}.${s}`, token_type: 'Bearer' });
    }
    send(404, { error: 'not_found' });
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));

  /**
   * 以 sub 身份登录（带着游客令牌就绑定这个游客）。走 /api/auth/start → 授权 → /auth/callback，
   * 返回回调页写进 localStorage 的会话 { token, user, ... }；失败返回 null。
   */
  async function login(base, sub, guestToken) {
    nextSub = sub;
    const st = await fetch(`${base}/api/auth/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(guestToken ? { Authorization: `Bearer ${guestToken}` } : {}) },
      body: '{}',
    });
    if (st.status !== 200) return null;
    const cookie = (st.headers.get('set-cookie') ?? '').split(';')[0];
    const cb = (await fetch((await st.json()).url, { redirect: 'manual' })).headers.get('location');
    const html = await (await fetch(cb, { headers: { Cookie: cookie }, redirect: 'manual' })).text();
    const m = /var d=(\{.*?\});\n/.exec(html);
    return m ? JSON.parse(m[1]).session ?? null : null;
  }

  return { login, close: () => server.close() };
}

/** 用 worker 的 SECRET 签一张会话令牌（只对本地；用来造一个 uid 固定的用户，比如 ADMIN_UIDS 里的那个）。 */
export function signTestSession(secret, uid, name = 'tester') {
  const body = b64u(JSON.stringify({ uid, name, skin: 'a', exp: Math.floor(Date.now() / 1000) + 3600 }));
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}

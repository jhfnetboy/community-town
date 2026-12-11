// Passport 登录的两个入口：
//   POST /api/auth/start  （可带游客会话令牌）→ { url }，并种下签名的登录状态 cookie
//   GET  /auth/callback   → 换令牌、验 id_token、绑定或建用户、签我们的会话，写进 localStorage 后回原页面
import { signSession, verifySession } from './auth';
import { clientIp } from './api';
import { isAdminUid } from './admin';
import { directoryOf, type Env } from './env';
import type { DirectoryApi } from './directory';
import {
  CALLBACK_PATH, STATE_TTL_SEC, cookieHeader, cookieName, authorizeUrl, checkDiscovery, cookieOf, issuerOf, newLoginState, openState, safeReturn,
  sameText, sealState, verifyIdToken, type Discovery, type Jwk,
} from './oidc';


/** 发现文档和 JWKS 在一个 isolate 里缓存 10 分钟；验签找不到 kid 时强制刷新一次（密钥轮换）。 */
const CACHE_MS = 10 * 60_000;
let cache: { issuer: string; at: number; disc: Discovery; keys: Jwk[] } | null = null;

async function fetchJson(url: string, init?: RequestInit): Promise<unknown> {
  // 不跟随跳转（workerd 不支持 'error'）：3xx 不算 ok，按失败处理
  const r = await fetch(url, { ...init, redirect: 'manual' });
  if (!r.ok) throw new Error(`${new URL(url).pathname} ${r.status}`);
  return r.json();
}

async function provider(issuer: string, fresh = false): Promise<{ disc: Discovery; keys: Jwk[] }> {
  if (!fresh && cache && cache.issuer === issuer && Date.now() - cache.at < CACHE_MS) return cache;
  const disc = checkDiscovery(issuer, await fetchJson(`${issuer}/.well-known/openid-configuration`));
  const jwks = (await fetchJson(disc.jwks_uri)) as { keys?: unknown };
  const keys = Array.isArray(jwks.keys) ? (jwks.keys as Jwk[]) : [];
  cache = { issuer, at: Date.now(), disc, keys };
  return cache;
}

const dirOf = (env: Env) => directoryOf(env) as unknown as DurableObjectStub<DirectoryApi & Rpc.DurableObjectBranded>;

function jsonRes(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers } });
}


/** 回调页：把会话写进 localStorage（和前端 api.ts 的 ct.session 同一格式），再回到原页面。失败时显示一句话和返回链接。 */
function landing(req: Request, body: { session?: unknown; ret: string; error?: string }): Response {
  const secure = new URL(req.url).protocol === 'https:';
  const data = JSON.stringify(body).replace(/</g, '\\u003c');
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Community Town</title></head>
<body style="font-family:system-ui,sans-serif;padding:2rem"><p id="m">…</p><script>
(function(){var d=${data};
if(d.session){try{localStorage.setItem('ct.session',JSON.stringify(d.session));}catch(e){}location.replace(d.ret);return;}
var m=document.getElementById('m');m.textContent=d.error||'Sign-in failed';var a=document.createElement('a');a.href=d.ret;a.textContent=' ←';m.appendChild(a);})();
</script></body></html>`;
  return new Response(html, {
    status: body.session ? 200 : 400,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      // 登录状态只用一次：不管成败都清掉
      'Set-Cookie': cookieHeader('', 0, secure),
    },
  });
}

export async function startLogin(req: Request, env: Env): Promise<Response> {
  if (req.method !== 'POST') return jsonRes({ error: { code: 'method_not_allowed', message: '只支持 POST' } }, 405);
  const issuer = issuerOf(env.PASSPORT_ISSUER);
  if (!issuer) return jsonRes({ error: { code: 'identity_provider_unconfigured', message: '登录服务没有配置' } }, 503);
  // 只接受本站页面发起的 JSON 请求：外站表单（text/plain、无预检）发不出 application/json，
  // 带了外站 Origin 的也拒绝。游客令牌只从 Authorization 头取，不从 URL 取。
  const origin = req.headers.get('Origin');
  if ((origin !== null && origin !== new URL(req.url).origin)
    || !(req.headers.get('Content-Type') ?? '').toLowerCase().startsWith('application/json')) {
    return jsonRes({ error: { code: 'forbidden', message: '只能从本站发起登录' } }, 403);
  }
  const auth = req.headers.get('Authorization');
  const bearer = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : null;
  let ret = '/';
  try { ret = safeReturn(((await req.json()) as { return?: unknown } | null)?.return); } catch { /* 空体就回首页 */ }
  // 浏览器里的游客：令牌有效才认，首次登录时绑定它
  const guest = (await verifySession(env.SECRET, bearer))?.uid ?? null;
  let disc: Discovery;
  try { ({ disc } = await provider(issuer)); } catch (e) {
    console.error('oidc discovery failed', e);
    return jsonRes({ error: { code: 'identity_provider_unavailable', message: '登录服务暂时连不上' } }, 503);
  }
  const url = new URL(req.url);
  const { st, challenge } = await newLoginState(ret, guest);
  const sealed = await sealState(env.SECRET, st);
  return jsonRes({ url: authorizeUrl(disc, `${url.origin}${CALLBACK_PATH}`, st, challenge) }, 200, {
    'Set-Cookie': cookieHeader(sealed, STATE_TTL_SEC, url.protocol === 'https:'),
  });
}

export async function finishLogin(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const st = await openState(env.SECRET, cookieOf(req.headers.get('Cookie'), cookieName(url.protocol === 'https:')));
  if (!st) return landing(req, { ret: '/', error: 'Sign-in expired. Please try again.' });
  const fail = (why: string, e?: unknown) => {
    console.error('oidc callback', why, e ?? '');
    return landing(req, { ret: st.ret, error: 'Sign-in failed. Please try again.' });
  };
  const state = url.searchParams.get('state');
  if (!state || !sameText(state, st.state)) return fail('state mismatch');
  if (url.searchParams.get('error')) return fail(`provider error ${url.searchParams.get('error')}`);
  const code = url.searchParams.get('code');
  if (!code || code.length > 2048) return fail('no code');
  const issuer = issuerOf(env.PASSPORT_ISSUER);
  if (!issuer) return fail('issuer unconfigured');
  const iss = url.searchParams.get('iss');
  if (iss !== null && iss !== issuer) return fail('iss mismatch');

  try {
    let { disc, keys } = await provider(issuer);
    const form = new URLSearchParams({
      grant_type: 'authorization_code', code, redirect_uri: `${url.origin}${CALLBACK_PATH}`,
      client_id: 'community-town-web', code_verifier: st.verifier,
    });
    const tok = (await fetchJson(disc.token_endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: form,
    })) as { id_token?: unknown };
    if (typeof tok.id_token !== 'string') return fail('no id_token');
    let claims;
    try { claims = await verifyIdToken(tok.id_token, keys, issuer, st.nonce); } catch (e) {
      // 可能是密钥轮换：刷新 JWKS 再试一次
      if (!(e instanceof Error) || e.message !== 'id_token key not found') throw e;
      ({ keys } = await provider(issuer, true));
      claims = await verifyIdToken(tok.id_token, keys, issuer, st.nonce);
    }
    const linked = await dirOf(env).linkIdentity(claims.iss, claims.sub, st.guest, clientIp(req));
    const token = await signSession(env.SECRET, { uid: linked.user.id, name: linked.user.name, skin: linked.user.skin });
    return landing(req, {
      ret: st.ret,
      session: { token, user: linked.user, admin: isAdminUid(env.ADMIN_UIDS, linked.user.id), linked: true },
    });
  } catch (e) {
    return fail('exchange or verify failed', e);
  }
}

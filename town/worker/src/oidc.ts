// 接 iDoris Passport（OIDC）的纯逻辑：PKCE、签名的登录状态、发现文档、id_token 验签。
// 授权码流程（公开客户端 + PKCE S256），id_token 用 EdDSA（Ed25519）签名，公钥在 JWKS。
// Passport 只给 openid / offline_access 两个 scope，不给邮箱和名字：我们只用 (iss, sub) 认人。

export const CLIENT_ID = 'community-town-web';
export const CALLBACK_PATH = '/auth/callback';
/** 登录状态 cookie 的有效期：从点「登录」到填完邮箱验证码回来，10 分钟够用。 */
export const STATE_TTL_SEC = 10 * 60;

const enc = new TextEncoder();
const dec = new TextDecoder();

export const b64u = (b: ArrayBuffer | Uint8Array): string => {
  const u = b instanceof Uint8Array ? b : new Uint8Array(b);
  let s = ''; for (const x of u) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
export const unb64u = (s: string): Uint8Array<ArrayBuffer> => {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error('not base64url');
  const t = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(t); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u;
};
const randomToken = (bytes = 32): string => b64u(crypto.getRandomValues(new Uint8Array(bytes)));

/**
 * 发行方地址。生产只接受 https；本地开发和 e2e 的假发行方允许 http://127.0.0.1 / localhost。
 * 不合法返回 null（调用方回 503，不回退成游客）。去掉末尾斜杠。
 */
export function issuerOf(raw: string | undefined): string | null {
  if (!raw) return null;
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  const loopback = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) return null;
  if (u.username || u.password || u.search || u.hash) return null;
  return u.href.replace(/\/+$/, '');
}

/** 登录后回到哪里：只接受本站的绝对路径，不能是 //host 这类跨站写法。 */
export function safeReturn(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length > 200) return '/';
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\') || /[\u0000-\u001F\u007F]/.test(raw)) return '/';
  return raw;
}

export interface PkcePair { verifier: string; challenge: string }
export async function pkce(): Promise<PkcePair> {
  const verifier = randomToken(32);
  const challenge = b64u(await crypto.subtle.digest('SHA-256', enc.encode(verifier)));
  return { verifier, challenge };
}

// ───────────── 签名的登录状态（放在 HttpOnly cookie 里） ─────────────

export interface LoginState {
  state: string; nonce: string; verifier: string;
  /** 登录后回到的本站路径 */
  ret: string;
  /** 发起登录时浏览器里的游客 uid（已验过会话令牌）；首次登录时绑定它。没有游客为 null。 */
  guest: string | null;
  exp: number;
}

async function hmac(secret: string, data: string): Promise<Uint8Array> {
  if (!secret || secret.length < 16) throw new Error('SECRET is missing or too short');
  const key = await crypto.subtle.importKey('raw', enc.encode(`oidc-state:${secret}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a[i]! ^ b[i]!; return d === 0;
}
/** 常数时间比较两个字符串（state 校验用）。 */
export const sameText = (a: string, b: string): boolean => sameBytes(enc.encode(a), enc.encode(b));

export async function newLoginState(ret: string, guest: string | null): Promise<{ st: LoginState; challenge: string }> {
  const { verifier, challenge } = await pkce();
  const st: LoginState = {
    state: randomToken(24), nonce: randomToken(24), verifier, ret: safeReturn(ret), guest,
    exp: Math.floor(Date.now() / 1000) + STATE_TTL_SEC,
  };
  return { st, challenge };
}

export async function sealState(secret: string, st: LoginState): Promise<string> {
  const body = b64u(enc.encode(JSON.stringify(st)));
  return `${body}.${b64u(await hmac(secret, body))}`;
}

export async function openState(secret: string, sealed: string | null | undefined): Promise<LoginState | null> {
  if (!sealed || sealed.length > 2048) return null;
  const [body, sig] = sealed.split('.');
  if (!body || !sig) return null;
  try {
    if (!sameBytes(await hmac(secret, body), unb64u(sig))) return null;
    const o = JSON.parse(dec.decode(unb64u(body))) as Partial<LoginState>;
    if (typeof o.state !== 'string' || typeof o.nonce !== 'string' || typeof o.verifier !== 'string') return null;
    if (typeof o.exp !== 'number' || o.exp < Date.now() / 1000) return null;
    const guest = typeof o.guest === 'string' ? o.guest : null;
    return { state: o.state, nonce: o.nonce, verifier: o.verifier, ret: safeReturn(o.ret), guest, exp: o.exp };
  } catch { return null; }
}

/**
 * 登录状态 cookie。https 下用 __Host- 前缀：浏览器只接受本源站、Secure、Path=/、不带 Domain 的写入，
 * 同一父域下的兄弟子域没法塞进自己的登录状态（否则可以让受害者首次登录绑到攻击者的游客）。
 * 本地 http 开发不能用 __Host-，退回普通名字。
 */
export const cookieName = (secure: boolean) => (secure ? '__Host-ct_oidc' : 'ct_oidc');

/** 写登录状态 cookie 的 Set-Cookie 值；maxAge 为 0 即清除。 */
export function cookieHeader(value: string, maxAge: number, secure: boolean): string {
  return `${cookieName(secure)}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

/** 从 Cookie 头里取一个 cookie 的值。 */
export function cookieOf(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

// ───────────── 发现文档、JWKS ─────────────

export interface Discovery { authorization_endpoint: string; token_endpoint: string; jwks_uri: string }

/** 三个端点必须和发行方同源，防止被改过的发现文档把令牌送到别处。 */
export function checkDiscovery(issuer: string, raw: unknown): Discovery {
  const o = (raw ?? {}) as Record<string, unknown>;
  const origin = new URL(issuer).origin;
  if (o.issuer !== issuer) throw new Error('discovery issuer mismatch');
  const pick = (k: keyof Discovery): string => {
    const v = o[k];
    if (typeof v !== 'string') throw new Error(`discovery ${k} missing`);
    const u = new URL(v);
    if (u.origin !== origin) throw new Error(`discovery ${k} is not on the issuer origin`);
    return u.href;
  };
  return { authorization_endpoint: pick('authorization_endpoint'), token_endpoint: pick('token_endpoint'), jwks_uri: pick('jwks_uri') };
}

export function authorizeUrl(d: Discovery, redirectUri: string, st: LoginState, challenge: string): string {
  const u = new URL(d.authorization_endpoint);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', CLIENT_ID);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('scope', 'openid');
  u.searchParams.set('state', st.state);
  u.searchParams.set('nonce', st.nonce);
  u.searchParams.set('code_challenge', challenge);
  u.searchParams.set('code_challenge_method', 'S256');
  return u.href;
}

export interface Jwk { kty?: string; crv?: string; x?: string; kid?: string; alg?: string; use?: string }

// ───────────── id_token 验签 ─────────────

export interface IdClaims { iss: string; sub: string }

/**
 * 校验 id_token：EdDSA 签名（按 kid 找 JWKS 里的 Ed25519 公钥）、iss、aud、azp、exp、iat、nonce、sub。
 * 任何一项不对就抛错。nowSec 可注入，便于测试。
 */
export async function verifyIdToken(
  token: string, keys: Jwk[], issuer: string, nonce: string, nowSec = Math.floor(Date.now() / 1000),
): Promise<IdClaims> {
  if (typeof token !== 'string' || token.length > 8192) throw new Error('id_token missing');
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('id_token malformed');
  const [h, p, s] = parts as [string, string, string];
  const header = JSON.parse(dec.decode(unb64u(h))) as { alg?: string; kid?: string };
  if (header.alg !== 'EdDSA') throw new Error('id_token alg must be EdDSA');
  const okp = keys.filter((k) => k.kty === 'OKP' && k.crv === 'Ed25519' && typeof k.x === 'string');
  const jwk = header.kid ? okp.find((k) => k.kid === header.kid) : okp.length === 1 ? okp[0] : undefined;
  if (!jwk) throw new Error('id_token key not found');
  const key = await crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'Ed25519', x: jwk.x }, { name: 'Ed25519' }, false, ['verify']);
  const ok = await crypto.subtle.verify({ name: 'Ed25519' }, key, unb64u(s), enc.encode(`${h}.${p}`));
  if (!ok) throw new Error('id_token signature invalid');

  const c = JSON.parse(dec.decode(unb64u(p))) as Record<string, unknown>;
  if (c.iss !== issuer) throw new Error('id_token iss mismatch');
  const aud = c.aud;
  if (!(aud === CLIENT_ID || (Array.isArray(aud) && aud.includes(CLIENT_ID)))) throw new Error('id_token aud mismatch');
  if (c.azp !== undefined && c.azp !== CLIENT_ID) throw new Error('id_token azp mismatch');
  // 多个受众时必须由 azp 指明是发给我们的（OIDC Core 3.1.3.7）
  if (Array.isArray(aud) && aud.length > 1 && c.azp !== CLIENT_ID) throw new Error('id_token azp missing');
  if (typeof c.exp !== 'number' || c.exp <= nowSec) throw new Error('id_token expired');
  if (typeof c.iat !== 'number' || c.iat > nowSec + 60) throw new Error('id_token iat in the future');
  if (c.nbf !== undefined && (typeof c.nbf !== 'number' || c.nbf > nowSec + 60)) throw new Error('id_token not yet valid');
  if (typeof c.nonce !== 'string' || !sameText(c.nonce, nonce)) throw new Error('id_token nonce mismatch');
  if (typeof c.sub !== 'string' || c.sub.length < 1 || c.sub.length > 255) throw new Error('id_token sub invalid');
  return { iss: issuer, sub: c.sub };
}

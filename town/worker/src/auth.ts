// 会话令牌：base64url(JSON 载荷) + "." + base64url(HMAC-SHA256(SECRET, 载荷))。
// 载荷 { uid, name, skin, exp }（exp 为秒）。比较签名用常数时间。
export interface Session { uid: string; name: string; skin: string; exp: number }

const enc = new TextEncoder();
const b64u = (b: ArrayBuffer | Uint8Array) => {
  const u = b instanceof Uint8Array ? b : new Uint8Array(b);
  let s = ''; for (const x of u) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const unb64u = (s: string) => {
  const t = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(t); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u;
};
async function hmac(secret: string, data: string): Promise<Uint8Array> {
  if (!secret || secret.length < 16) throw new Error('SECRET is missing or too short');
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a[i]! ^ b[i]!; return d === 0;
}

export async function signSession(secret: string, s: Omit<Session, 'exp'>, ttlSec = 60 * 60 * 24 * 30): Promise<string> {
  const body = b64u(enc.encode(JSON.stringify({ ...s, exp: Math.floor(Date.now() / 1000) + ttlSec })));
  return `${body}.${b64u(await hmac(secret, body))}`;
}

export async function verifySession(secret: string, token: string | null | undefined): Promise<Session | null> {
  if (!token || token.length > 2048) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  try {
    if (!sameBytes(await hmac(secret, body), unb64u(sig))) return null;
    const s = JSON.parse(new TextDecoder().decode(unb64u(body))) as Session;
    if (typeof s.uid !== 'string' || typeof s.name !== 'string' || typeof s.exp !== 'number' || s.exp < Date.now() / 1000) return null;
    return { uid: s.uid, name: s.name, skin: typeof s.skin === 'string' ? s.skin : 'default', exp: s.exp };
  } catch { return null; }
}

/** 取请求里的令牌：Authorization: Bearer … 或 ?token=…（WebSocket 只能用后者） */
export function tokenOf(req: Request): string | null {
  const h = req.headers.get('Authorization');
  if (h?.startsWith('Bearer ')) return h.slice(7).trim();
  return new URL(req.url).searchParams.get('token');
}

/** API key 的存储形式：SHA-256 十六进制 */
export async function sha256Hex(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)));
  return [...d].map((x) => x.toString(16).padStart(2, '0')).join('');
}
export const safeEqual = (a: string, b: string) => sameBytes(enc.encode(a), enc.encode(b));

import { describe, expect, it } from 'vitest';
import {
  CLIENT_ID, authorizeUrl, b64u, checkDiscovery, cookieHeader, cookieName, cookieOf, issuerOf, newLoginState, openState, safeReturn, sealState,
  verifyIdToken, type Jwk,
} from '../src/oidc';

const ISS = 'https://passport.example.org';
const SECRET = 'test-secret-at-least-16-chars';
const enc = new TextEncoder();

async function keyPair(kid = 'k1'): Promise<{ priv: CryptoKey; jwk: Jwk }> {
  const kp = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const pub = (await crypto.subtle.exportKey('jwk', kp.publicKey)) as JsonWebKey;
  return { priv: kp.privateKey, jwk: { kty: 'OKP', crv: 'Ed25519', x: pub.x, kid } };
}

async function mint(priv: CryptoKey, claims: Record<string, unknown>, header: Record<string, unknown> = { alg: 'EdDSA', kid: 'k1' }): Promise<string> {
  const h = b64u(enc.encode(JSON.stringify(header)));
  const p = b64u(enc.encode(JSON.stringify(claims)));
  const s = b64u(await crypto.subtle.sign({ name: 'Ed25519' }, priv, enc.encode(`${h}.${p}`)));
  return `${h}.${p}.${s}`;
}

const NOW = 1_800_000_000;
const good = (over: Record<string, unknown> = {}) => ({ iss: ISS, aud: CLIENT_ID, sub: 'user-1', nonce: 'n1', iat: NOW - 5, exp: NOW + 300, ...over });

describe('verifyIdToken', () => {
  it('签名、iss、aud、nonce 都对就返回 (iss, sub)；aud 可以是数组', async () => {
    const { priv, jwk } = await keyPair();
    expect(await verifyIdToken(await mint(priv, good()), [jwk], ISS, 'n1', NOW)).toEqual({ iss: ISS, sub: 'user-1' });
    expect(await verifyIdToken(await mint(priv, good({ aud: ['other', CLIENT_ID], azp: CLIENT_ID })), [jwk], ISS, 'n1', NOW)).toEqual({ iss: ISS, sub: 'user-1' });
  });

  it('别的密钥签的、改过载荷的、alg 不是 EdDSA 的都拒绝', async () => {
    const { priv, jwk } = await keyPair();
    const other = await keyPair();
    await expect(verifyIdToken(await mint(other.priv, good()), [jwk], ISS, 'n1', NOW)).rejects.toThrow('signature');
    const t = await mint(priv, good());
    const [h, , s] = t.split('.');
    const forged = `${h}.${b64u(enc.encode(JSON.stringify(good({ sub: 'admin' }))))}.${s}`;
    await expect(verifyIdToken(forged, [jwk], ISS, 'n1', NOW)).rejects.toThrow('signature');
    await expect(verifyIdToken(await mint(priv, good(), { alg: 'none', kid: 'k1' }), [jwk], ISS, 'n1', NOW)).rejects.toThrow('EdDSA');
    await expect(verifyIdToken(await mint(priv, good(), { alg: 'EdDSA', kid: 'nope' }), [jwk], ISS, 'n1', NOW)).rejects.toThrow('key not found');
  });

  it('iss、aud、azp、过期、iat 在未来、nonce、sub 各自不对都拒绝', async () => {
    const { priv, jwk } = await keyPair();
    const bad = async (c: Record<string, unknown>, nonce = 'n1') => verifyIdToken(await mint(priv, good(c)), [jwk], ISS, nonce, NOW);
    await expect(bad({ iss: 'https://evil.example' })).rejects.toThrow('iss');
    await expect(bad({ aud: 'pilothouse-macos' })).rejects.toThrow('aud');
    await expect(bad({ azp: 'pilothouse-macos' })).rejects.toThrow('azp');
    await expect(bad({ exp: NOW })).rejects.toThrow('expired');
    await expect(bad({ iat: NOW + 120 })).rejects.toThrow('iat');
    await expect(bad({}, 'other-nonce')).rejects.toThrow('nonce');
    await expect(bad({ sub: '' })).rejects.toThrow('sub');
    await expect(bad({ aud: ['other', 'pilothouse-macos'] })).rejects.toThrow('aud');
    await expect(bad({ aud: ['other', CLIENT_ID] })).rejects.toThrow('azp missing');
    await expect(bad({ nbf: NOW + 120 })).rejects.toThrow('not yet valid');
    await expect(bad({ nbf: 'soon' })).rejects.toThrow('not yet valid');
  });
});

describe('登录状态', () => {
  it('封好的状态能原样打开；改一个字或换密钥都打不开；过期打不开', async () => {
    const { st } = await newLoginState('/t/little-town', '11111111-1111-4111-8111-111111111111');
    const sealed = await sealState(SECRET, st);
    expect(await openState(SECRET, sealed)).toEqual(st);
    expect(await openState('another-secret-16chars', sealed)).toBeNull();
    const [body, sig] = sealed.split('.');
    expect(await openState(SECRET, `${body}x.${sig}`)).toBeNull();
    expect(await openState(SECRET, await sealState(SECRET, { ...st, exp: Math.floor(Date.now() / 1000) - 1 }))).toBeNull();
  });

  it('回跳地址只收本站路径', () => {
    expect(safeReturn('/t/little-town#entry-1')).toBe('/t/little-town#entry-1');
    for (const bad of ['//evil.example/x', 'https://evil.example', '/\\evil.example', 'javascript:alert(1)', 42, '/a\nb']) {
      expect(safeReturn(bad)).toBe('/');
    }
  });

  it('https 下登录状态 cookie 用 __Host- 前缀：Secure、Path=/、不带 Domain', () => {
    const c = cookieHeader('v', 600, true);
    expect(c.startsWith('__Host-ct_oidc=v;')).toBe(true);
    expect(c).toContain('; Secure');
    expect(c).toContain('; Path=/;');
    expect(c).toContain('HttpOnly');
    expect(c).not.toMatch(/Domain=/i);
    expect(cookieName(true)).toBe('__Host-ct_oidc');
    expect(cookieHeader('', 0, false)).toBe('ct_oidc=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax');
  });

  it('cookie 按名字取值', () => {
    expect(cookieOf('a=1; ct_oidc=xyz.abc; b=2', 'ct_oidc')).toBe('xyz.abc');
    expect(cookieOf('xct_oidc=1', 'ct_oidc')).toBeNull();
    expect(cookieOf(null, 'ct_oidc')).toBeNull();
  });
});

describe('发行方和发现文档', () => {
  it('生产只收 https；回环地址可以 http；带查询或凭据的不收', () => {
    expect(issuerOf('https://passport.idoris.ai/')).toBe('https://passport.idoris.ai');
    expect(issuerOf('http://127.0.0.1:9911')).toBe('http://127.0.0.1:9911');
    for (const bad of [undefined, '', 'http://passport.idoris.ai', 'https://u:p@passport.idoris.ai', 'https://passport.idoris.ai/?x=1', 'not a url']) {
      expect(issuerOf(bad)).toBeNull();
    }
  });

  it('端点必须和发行方同源，issuer 字段必须一致', () => {
    const doc = { issuer: ISS, authorization_endpoint: `${ISS}/a`, token_endpoint: `${ISS}/t`, jwks_uri: `${ISS}/j` };
    expect(checkDiscovery(ISS, doc).token_endpoint).toBe(`${ISS}/t`);
    expect(() => checkDiscovery(ISS, { ...doc, token_endpoint: 'https://evil.example/t' })).toThrow('origin');
    expect(() => checkDiscovery(ISS, { ...doc, issuer: 'https://evil.example' })).toThrow('issuer');
  });

  it('授权地址带 PKCE、state、nonce，只要 openid', async () => {
    const { st, challenge } = await newLoginState('/', null);
    const u = new URL(authorizeUrl({ authorization_endpoint: `${ISS}/a`, token_endpoint: '', jwks_uri: '' }, 'https://town.example/auth/callback', st, challenge));
    expect(Object.fromEntries(u.searchParams)).toEqual({
      response_type: 'code', client_id: CLIENT_ID, redirect_uri: 'https://town.example/auth/callback', scope: 'openid',
      state: st.state, nonce: st.nonce, code_challenge: challenge, code_challenge_method: 'S256',
    });
  });
});

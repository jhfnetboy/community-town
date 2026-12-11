// Worker 入口：路由、鉴权、地图文件、静态资源。
import { finishLogin, startLogin } from './authroutes';
import type { Env } from './env';
import { verifySession, tokenOf } from './auth';
import { SLUG_RE } from '../../shared/protocol';
import { handleApi } from './api';

export { TownRoom } from './room';
export { Directory } from './directory';

const MIME: Record<string, string> = {
  tmj: 'application/json; charset=utf-8', json: 'application/json; charset=utf-8',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
  js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', svg: 'image/svg+xml',
};

const extOf = (p: string) => p.slice(p.lastIndexOf('.') + 1).toLowerCase();
const cacheFor = (p: string) => (['tmj', 'json'].includes(extOf(p)) ? 'public, max-age=60' : 'public, max-age=86400');

function safeDecode(s: string): string | null {
  try { return decodeURIComponent(s); } catch { return null; }
}

/** /maps/<slug>/<path>：先 R2，再静态文件 */
async function serveMap(req: Request, env: Env, url: URL): Promise<Response> {
  if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('method not allowed', { status: 405 });
  const rest = url.pathname.slice('/maps/'.length);
  const decoded = safeDecode(rest);
  if (decoded === null) return new Response('bad path', { status: 400 });
  const segs = decoded.split('/');
  // 禁止 ..、空段、反斜杠、控制字符
  if (segs.length < 2 || segs.some((s) => !s || s === '.' || s === '..' || s.includes('\\') || /[\u0000-\u001f]/.test(s)) || !SLUG_RE.test(segs[0]!)) {
    return new Response('bad path', { status: 400 });
  }
  const ext = extOf(decoded);
  const baseHeaders: Record<string, string> = {
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': cacheFor(decoded),
  };
  const obj = await env.TOWN_FILES.get(`maps/${decoded}`);
  if (obj) {
    return new Response(req.method === 'HEAD' ? null : obj.body, {
      headers: { ...baseHeaders, 'Content-Type': MIME[ext] ?? 'application/octet-stream', ETag: obj.httpEtag },
    });
  }
  const res = await env.ASSETS.fetch(req);
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(baseHeaders)) out.headers.set(k, v);
  if (res.ok && MIME[ext]) out.headers.set('Content-Type', MIME[ext]!);
  return out;
}

/** /ws/<slug>：校验令牌后把连接转给小镇的 Durable Object */
async function serveWs(req: Request, env: Env, url: URL): Promise<Response> {
  if (req.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
  const slug = safeDecode(url.pathname.slice('/ws/'.length));
  if (!slug || !SLUG_RE.test(slug)) return new Response('bad slug', { status: 400 });
  let session;
  try { session = await verifySession(env.SECRET, tokenOf(req)); } catch { return new Response('server misconfigured', { status: 500 }); }
  if (!session) return new Response('unauthorized', { status: 401 });

  const headers = new Headers(req.headers);
  for (const k of [...headers.keys()]) if (k.toLowerCase().startsWith('x-town-')) headers.delete(k); // 不信任客户端自带的
  headers.set('X-Town-Uid', session.uid);
  headers.set('X-Town-Name', encodeURIComponent(session.name));
  headers.set('X-Town-Skin', encodeURIComponent(session.skin));
  headers.set('X-Town-Slug', slug);
  const entry = url.searchParams.get('entry');
  if (entry && entry.length <= 64) headers.set('X-Town-Entry', encodeURIComponent(entry));

  const stub = env.TOWN_ROOM.get(env.TOWN_ROOM.idFromName(slug));
  return stub.fetch(new Request(req, { headers }));
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const p = url.pathname;
    try {
      if (p.startsWith('/ws/')) return await serveWs(req, env, url);
      if (p.startsWith('/maps/')) return await serveMap(req, env, url);
      if (p === '/api/auth/start') return await startLogin(req, env);
      if (p === '/auth/callback') return await finishLogin(req, env);
      if (p === '/api' || p.startsWith('/api/')) return await handleApi(req, env, url);
      if (/^\/t\/[^/]+\/?$/.test(p) || /^\/admin\/?$/.test(p)) {
        // 前端单页：取 / 对应的 index.html（直接取 /index.html 会被静态资源重定向到 /）
        return await env.ASSETS.fetch(new Request(new URL('/', url), { method: 'GET', headers: req.headers }));
      }
      return await env.ASSETS.fetch(req);
    } catch (e) {
      console.error('unhandled', p, e);
      return new Response('internal error', { status: 500 });
    }
  },
} satisfies ExportedHandler<Env>;

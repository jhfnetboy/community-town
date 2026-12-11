// /api 的 HTTP 入口。鉴权在这里，数据在 Directory。错误一律 {error:{code,message}}。
import { isAdminUid } from './admin';
import { parseTmj, type Tmj } from '../../shared/tmj';
import { safeEqual, signSession, tokenOf, verifySession } from './auth';
import type { DirectoryApi } from './directory';
import { directoryOf, type Env } from './env';
import type { TownRoom } from './room';
import { routeManage } from './manage';
import { CodedError, checkLabel, checkNote, checkSkin, checkSlug, cleanPersonName } from './market';

const STATUS: Record<string, number> = {
  bad_request: 400,
  bad_path: 400,
  bad_map: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  rate_limited: 429,
  internal: 500,
};

const EXT_TYPE: Record<string, string> = {
  tmj: 'application/json',
  json: 'application/json',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  js: 'text/javascript',
};

const MAX_FILE = 25 * 1024 * 1024;

function known(code: string): boolean {
  return Object.prototype.hasOwnProperty.call(STATUS, code);
}

function cors(): Headers {
  const headers = new Headers();
  headers.set('Access-Control-Allow-Origin', '*');
  headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
  headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Api-Key');
  headers.set('Access-Control-Max-Age', '86400');
  return headers;
}

function json(body: unknown, status = 200): Response {
  const headers = cors();
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  return new Response(JSON.stringify(body), { status, headers });
}

function explain(error: unknown): { status: number; code: string; message: string } {
  if (error instanceof Error && error.message.includes('SECRET')) {
    return { status: 500, code: 'internal', message: '服务未配置密钥' };
  }
  const message = error instanceof Error ? error.message : '';
  const name = error instanceof Error ? error.name : '';
  const tagged = /\[([a-z_]+)\] ([\s\S]*)$/.exec(message);
  const code = tagged && known(tagged[1] ?? '') ? tagged[1]! : known(name) ? name : '';
  if (!code) return { status: 500, code: 'internal', message: '内部错误' };
  return { status: STATUS[code] ?? 500, code, message: tagged && tagged[1] === code ? tagged[2]! : message };
}

function directoryStub(env: Env): DurableObjectStub<DirectoryApi & Rpc.DurableObjectBranded> {
  return directoryOf(env) as unknown as DurableObjectStub<DirectoryApi & Rpc.DurableObjectBranded>;
}

export function clientIp(req: Request): string {
  const cf = req.headers.get('CF-Connecting-IP')?.trim() ?? '';
  if (/^[A-Za-z0-9.:]{1,64}$/.test(cf)) return cf;
  return 'unknown';
}

function bearer(req: Request): string | null {
  const header = req.headers.get('Authorization');
  if (!header?.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  if (token.length < 1 || token.length > 4096) return null;
  return token;
}

function adminOk(req: Request, env: Env): boolean {
  const token = bearer(req);
  const want = env.ADMIN_TOKEN ?? '';
  if (!token || want.length < 8 || token.length !== want.length) return false;
  return safeEqual(token, want);
}

async function readJson(req: Request): Promise<unknown> {
  const text = await req.text();
  if (text.length > 20_000) throw new CodedError('bad_request', '请求体太大');
  try { return JSON.parse(text); } catch { throw new CodedError('bad_request', '请求体不是 JSON'); }
}

function obj(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CodedError('bad_request', '请求体要是 JSON 对象');
  return value as Record<string, unknown>;
}

function asString(value: unknown, what: string): string {
  if (typeof value !== 'string') throw new CodedError('bad_request', `${what}不合法`);
  return value;
}

function asQty(value: unknown): number {
  if (typeof value !== 'number') throw new CodedError('bad_request', '数量要是 1 到 999 的整数');
  return value;
}

function decodePart(raw: string, code: 'bad_request' | 'bad_path'): string {
  try { return decodeURIComponent(raw); } catch { throw new CodedError(code, '路径不合法'); }
}

function checkMapPath(path: string): { path: string; contentType: string } {
  if (path.length < 1 || path.length > 180 || !/^[a-zA-Z0-9._/-]+$/.test(path)) throw new CodedError('bad_path', '文件路径不合法');
  const parts = path.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) throw new CodedError('bad_path', '文件路径不合法');
  const base = parts[parts.length - 1] ?? '';
  const dot = base.lastIndexOf('.');
  const ext = dot <= 0 ? '' : base.slice(dot + 1).toLowerCase();
  const contentType = EXT_TYPE[ext];
  if (!contentType) throw new CodedError('bad_path', '不允许这个扩展名');
  return { path, contentType };
}

function publicTown(town: { slug: string; name: string; specialty: string | null; mapUrl: string; online: number; doors: unknown[] }) {
  return { slug: town.slug, name: town.name, specialty: town.specialty, mapUrl: town.mapUrl, online: town.online, doors: town.doors };
}

async function requireUser(req: Request, env: Env) {
  const session = await verifySession(env.SECRET, tokenOf(req));
  if (!session) throw new CodedError('unauthorized', '请先登录');
  return session;
}

async function requireCommunity(req: Request, env: Env): Promise<{ id: string; name: string }> {
  const key = req.headers.get('X-Api-Key')?.trim() ?? '';
  if (key.length < 16 || key.length > 128) throw new CodedError('unauthorized', '缺少社区密钥');
  const found = await directoryStub(env).communityByKey(key);
  if (!found) throw new CodedError('unauthorized', '社区密钥无效');
  return found;
}

async function readFile(req: Request): Promise<ArrayBuffer> {
  const declared = Number(req.headers.get('Content-Length') ?? '');
  if (Number.isFinite(declared) && declared > MAX_FILE) throw new CodedError('bad_request', '文件不能超过 25MB');
  const buf = await req.arrayBuffer();
  if (buf.byteLength < 1) throw new CodedError('bad_request', '文件是空的');
  if (buf.byteLength > MAX_FILE) throw new CodedError('bad_request', '文件不能超过 25MB');
  return buf;
}

function assertTownMap(path: string, buf: ArrayBuffer): void {
  const base = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  if (base !== 'town.tmj') return;
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { throw new CodedError('bad_map', 'town.tmj 不是 UTF-8'); }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new CodedError('bad_map', 'town.tmj 不是合法 JSON'); }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as Tmj).layers)) throw new CodedError('bad_map', '地图格式不对');
  try { parseTmj(parsed as Tmj); } catch (error) {
    const message = error instanceof Error ? error.message : '地图解析失败';
    throw new CodedError('bad_map', message.length > 160 ? '地图解析失败' : message);
  }
}

export async function handleApi(req: Request, env: Env, url: URL): Promise<Response> {
  const path = url.pathname.length > 1 && url.pathname.endsWith('/') ? url.pathname.slice(0, -1) : url.pathname;
  if (!path.startsWith('/api')) return json({ error: { code: 'not_found', message: '没有这个接口' } }, 404);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors() });
  try {
    return await route(req, env, path);
  } catch (error) {
    const explained = explain(error);
    return json({ error: { code: explained.code, message: explained.message } }, explained.status);
  }
}

async function route(req: Request, env: Env, path: string): Promise<Response> {
  const dir = () => directoryStub(env);
  if (path.startsWith('/api/manage/')) {
    const res = await routeManage(req, env, path);
    if (res) return res;
    throw new CodedError('not_found', '没有这个接口');
  }
  if (req.method === 'POST' && path === '/api/session') return postSession(req, env);
  if (req.method === 'GET' && path === '/api/me') return getMe(req, env);
  if (req.method === 'GET' && path === '/api/towns') {
    const towns = await dir().listTowns();
    return json({ towns: towns.map(publicTown) });
  }
  if (req.method === 'POST' && path === '/api/towns') return postTown(req, env);
  if (req.method === 'POST' && path === '/api/applications') return postApplication(req, env);
  if (req.method === 'GET' && path === '/api/market') return json(await dir().market());
  if (req.method === 'POST' && path === '/api/market/offers') return postOffer(req, env);
  if (req.method === 'POST' && path === '/api/station/sell') return postStationSell(req, env);
  if (req.method === 'POST' && path === '/api/doors') return postDoor(req, env);

  let match = /^\/api\/towns\/([^/]+)$/.exec(path);
  if (req.method === 'GET' && match) {
    const slug = checkSlug(decodePart(match[1] ?? '', 'bad_request'));
    const town = await dir().townDetail(slug);
    if (!town) throw new CodedError('not_found', '没有这个小镇');
    return json(publicTown(town));
  }

  match = /^\/api\/towns\/([^/]+)\/files\/(.+)$/.exec(path);
  if (req.method === 'PUT' && match) return putTownFile(req, env, decodePart(match[1] ?? '', 'bad_path'), match[2] ?? '');

  match = /^\/api\/admin\/towns\/([^/]+)\/plots\/([^/]+)\/release$/.exec(path);
  if (req.method === 'POST' && match) return releasePlot(req, env, decodePart(match[1] ?? '', 'bad_request'), decodePart(match[2] ?? '', 'bad_request'));

  match = /^\/api\/applications\/([^/]+)\/approve$/.exec(path);
  if (req.method === 'POST' && match) return approveApplication(req, env, decodePart(match[1] ?? '', 'bad_request'));

  match = /^\/api\/doors\/([^/]+)\/accept$/.exec(path);
  if (req.method === 'POST' && match) return acceptDoor(req, env, decodePart(match[1] ?? '', 'bad_request'));

  match = /^\/api\/market\/offers\/([^/]+)\/(take|cancel)$/.exec(path);
  if (req.method === 'POST' && match) return actOffer(req, env, decodePart(match[1] ?? '', 'bad_request'), match[2] === 'cancel');

  throw new CodedError('not_found', '没有这个接口');
}

async function postSession(req: Request, env: Env): Promise<Response> {
  const body = obj(await readJson(req));
  const name = cleanPersonName(body.name);
  const skin = checkSkin(body.skin);
  const old = await verifySession(env.SECRET, tokenOf(req));
  const uid = old?.uid ?? crypto.randomUUID();
  const bundle = await directoryStub(env).upsertUser(uid, name, skin, clientIp(req));
  const token = await signSession(env.SECRET, { uid: bundle.user.id, name: bundle.user.name, skin: bundle.user.skin });
  return json({ token, user: bundle.user, inventory: bundle.inventory, admin: isAdminUid(env.ADMIN_UIDS, bundle.user.id) });
}

async function getMe(req: Request, env: Env): Promise<Response> {
  const session = await requireUser(req, env);
  const me = await directoryStub(env).me(session.uid);
  if (!me) throw new CodedError('not_found', '没有这个用户');
  const linked = await directoryStub(env).isLinked(session.uid);
  return json({ ...me, admin: isAdminUid(env.ADMIN_UIDS, session.uid), linked });
}

async function postApplication(req: Request, env: Env): Promise<Response> {
  const body = obj(await readJson(req));
  const name = checkLabel(body.name, 1, 40, '社区名字');
  const contact = checkLabel(body.contact, 1, 80, '联系方式');
  const note = checkNote(body.note);
  const created = await directoryStub(env).apply({ name, contact, note }, clientIp(req));
  return json(created, 201);
}

async function approveApplication(req: Request, env: Env, id: string): Promise<Response> {
  if (!adminOk(req, env)) throw new CodedError('unauthorized', '需要管理员令牌');
  return json(await directoryStub(env).approve(id));
}

/** 管理员把一块地恢复成无主（清理测试占用、处理纠纷）。要管理员令牌。 */
async function releasePlot(req: Request, env: Env, slugRaw: string, plotId: string): Promise<Response> {
  if (!adminOk(req, env)) throw new CodedError('unauthorized', '需要管理员令牌');
  const slug = checkSlug(slugRaw);
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(plotId)) throw new CodedError('bad_request', '地块编号不合法');
  if (!(await directoryStub(env).town(slug))) throw new CodedError('not_found', '没有这个小镇');
  const room = env.TOWN_ROOM.get(env.TOWN_ROOM.idFromName(slug)) as unknown as DurableObjectStub<TownRoom>;
  const r = await room.adminReleasePlot(slug, plotId);
  if (!r.ok) throw new CodedError(r.code === 'busy' ? 'conflict' : 'not_found', r.code === 'busy' ? '这块地正忙，请稍后再试' : '没有这块地');
  return json({ released: r.released, plot: r.plot });
}

async function postTown(req: Request, env: Env): Promise<Response> {
  const community = await requireCommunity(req, env);
  const body = obj(await readJson(req));
  const town = await directoryStub(env).createTown(community.id, {
    slug: asString(body.slug, '小镇代号'),
    name: asString(body.name, '小镇名字'),
    specialty: asString(body.specialty, '特产'),
  });
  return json(town, 201);
}

async function putTownFile(req: Request, env: Env, slugRaw: string, pathRaw: string): Promise<Response> {
  const community = await requireCommunity(req, env);
  const slug = checkSlug(slugRaw);
  const file = checkMapPath(decodePart(pathRaw, 'bad_path'));
  const town = await directoryStub(env).townDetail(slug);
  if (!town) throw new CodedError('not_found', '没有这个小镇');
  if (town.communityId !== community.id) throw new CodedError('forbidden', '这个小镇不属于当前社区');
  const buf = await readFile(req);
  assertTownMap(file.path, buf);
  const key = `maps/${slug}/${file.path}`;
  await env.TOWN_FILES.put(key, buf, { httpMetadata: { contentType: file.contentType } });
  return json({ key, bytes: buf.byteLength });
}

async function postDoor(req: Request, env: Env): Promise<Response> {
  const community = await requireCommunity(req, env);
  const body = obj(await readJson(req));
  const door = await directoryStub(env).requestDoor(
    asString(body.fromSlug, '起点小镇'),
    asString(body.toSlug, '终点小镇'),
    asString(body.entry, '入口名字'),
    community.id,
  );
  return json(door, 201);
}

async function acceptDoor(req: Request, env: Env, id: string): Promise<Response> {
  const community = await requireCommunity(req, env);
  return json(await directoryStub(env).acceptDoor(id, community.id));
}

async function postStationSell(req: Request, env: Env): Promise<Response> {
  const session = await requireUser(req, env);
  const body = obj(await readJson(req));
  const sold = await directoryStub(env).sell(session.uid, asString(body.item, '物品'), asQty(body.qty));
  return json(sold);
}

async function postOffer(req: Request, env: Env): Promise<Response> {
  const session = await requireUser(req, env);
  const body = obj(await readJson(req));
  const town = body.town == null || body.town === '' ? '' : asString(body.town, '小镇代号');
  const created = await directoryStub(env).createOffer(
    session.uid,
    asString(body.give, '给出的物品'),
    asQty(body.giveQty),
    asString(body.want, '想要的物品'),
    asQty(body.wantQty),
    town,
  );
  return json(created, 201);
}

async function actOffer(req: Request, env: Env, id: string, cancel: boolean): Promise<Response> {
  const session = await requireUser(req, env);
  const stub = directoryStub(env);
  const result = cancel ? await stub.cancelOffer(session.uid, id) : await stub.takeOffer(session.uid, id);
  return json(result);
}

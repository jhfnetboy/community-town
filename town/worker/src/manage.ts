// 管理后台接口 /api/manage/*。会话令牌走 Authorization 头（不用 cookie，所以没有 CSRF）。
// 谁能进：必须已绑 iDoris Passport；再按角色放行——
//   平台管理员：ADMIN_UIDS 里的 uid，什么都能管；
//   社区管理员：community_admins 表里的 uid，只能管自己社区的东西。
// 每个接口都在这里先校验角色，Directory 只做数据层的校验。
import { isAdminUid } from './admin';
import { verifySession } from './auth';
import type { CommunityView, DirectoryApi } from './directory';
import { directoryOf, type Env } from './env';
import { CodedError } from './market';

export interface Manager {
  uid: string;
  /** 平台管理员 */
  platform: boolean;
  /** 自己管理的社区（平台管理员也可能同时是某个社区的管理员） */
  communities: { id: string; name: string }[];
}

const dirOf = (env: Env) => directoryOf(env) as unknown as DurableObjectStub<DirectoryApi & Rpc.DurableObjectBranded>;

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });

/** 校验会话 → 已绑 Passport → 是平台或社区管理员。任何一步不过就抛错。 */
export async function requireManager(req: Request, env: Env): Promise<Manager> {
  // 只认 Authorization 头：后台令牌不该出现在 URL 里（会进日志、历史记录）
  const auth = req.headers.get('Authorization');
  const session = await verifySession(env.SECRET, auth?.startsWith('Bearer ') ? auth.slice(7).trim() : null);
  if (!session) throw new CodedError('unauthorized', '请先登录');
  const view = await dirOf(env).managerOf(session.uid);
  if (!view.linked) throw new CodedError('forbidden', '管理后台要先用 iDoris Passport 登录');
  const platform = isAdminUid(env.ADMIN_UIDS, session.uid);
  if (!platform && view.communities.length === 0) throw new CodedError('forbidden', '你不是管理员');
  return { uid: session.uid, platform, communities: view.communities };
}

export function requirePlatform(m: Manager): void {
  if (!m.platform) throw new CodedError('forbidden', '只有平台管理员能做这件事');
}

/** 能不能管这个社区：平台管理员都能；社区管理员只能管自己的。 */
export function canManageCommunity(m: Manager, communityId: string | null): boolean {
  return m.platform || (!!communityId && m.communities.some((c) => c.id === communityId));
}

async function body(req: Request): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (text.length > 16 * 1024) throw new CodedError('bad_request', '请求太大');
  if (!text) return {};
  let v: unknown;
  try { v = JSON.parse(text); } catch { throw new CodedError('bad_request', '不是合法的 JSON'); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new CodedError('bad_request', '请求体要是对象');
  return v as Record<string, unknown>;
}

const part = (raw: string | undefined): string => {
  try { return decodeURIComponent(raw ?? ''); } catch { throw new CodedError('bad_request', '路径不合法'); }
};

/** 处理 /api/manage/*；不认识的路径返回 null，交给调用方回 404。 */
export async function routeManage(req: Request, env: Env, path: string): Promise<Response | null> {
  const m = await requireManager(req, env);
  const dir = dirOf(env);
  const get = req.method === 'GET';
  const post = req.method === 'POST';

  if (get && path === '/api/manage/me') return json({ uid: m.uid, platform: m.platform, communities: m.communities });

  // ───── 平台管理员 ─────
  if (get && path === '/api/manage/applications') {
    requirePlatform(m);
    return json({ applications: await dir.listApplications() });
  }
  let match = /^\/api\/manage\/applications\/([^/]+)\/(approve|reject)$/.exec(path);
  if (post && match) {
    requirePlatform(m);
    const id = part(match[1]);
    return json(match[2] === 'approve' ? await dir.approve(id) : await dir.rejectApplication(id));
  }
  if (get && path === '/api/manage/communities') {
    const all: CommunityView[] = await dir.listCommunities();
    // 社区管理员只看到自己的社区
    return json({ communities: all.filter((c) => canManageCommunity(m, c.id)) });
  }
  match = /^\/api\/manage\/communities\/([^/]+)\/admins$/.exec(path);
  if (post && match) {
    requirePlatform(m);
    const b = await body(req);
    if (typeof b.uid !== 'string') throw new CodedError('bad_request', '缺少用户 ID');
    return json(await dir.addCommunityAdmin(part(match[1]), b.uid.trim()));
  }
  match = /^\/api\/manage\/communities\/([^/]+)\/admins\/([^/]+)\/remove$/.exec(path);
  if (post && match) {
    requirePlatform(m);
    return json(await dir.removeCommunityAdmin(part(match[1]), part(match[2])));
  }
  return null;
}

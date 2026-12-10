// Worker 的绑定和变量。wrangler.jsonc 里的名字要和这里一致。
import type { DirectoryRpc } from '../../shared/directory-api';

export interface Env {
  ASSETS: Fetcher;                                   // 静态文件：前端、内置小镇地图、/city/
  TOWN_FILES: R2Bucket;                              // 社区上传的地图：maps/<slug>/…
  TOWN_ROOM: DurableObjectNamespace;                 // 一个小镇一个实例：idFromName(slug)
  DIRECTORY: DurableObjectNamespace<DirectoryRpc & Rpc.DurableObjectBranded>; // 全局一个：idFromName('directory')
  SECRET: string;                                    // 会话令牌签名密钥（wrangler secret）
  ADMIN_TOKEN: string;                               // 平台管理员令牌（wrangler secret）
  ADMIN_UIDS?: string;                               // 管理员用户 id，逗号分隔（wrangler secret，不写进 wrangler.jsonc）
  PUBLIC_ORIGIN?: string;                            // 例如 https://town.aastar.io
  PASSPORT_ISSUER?: string;                          // iDoris Passport（OIDC）发行方，例如 https://passport.idoris.ai；没配时登录接口回 503
}

export const directoryOf = (env: Env) => env.DIRECTORY.get(env.DIRECTORY.idFromName('directory'));

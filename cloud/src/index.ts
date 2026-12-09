// community-town 在 Cloudflare 上的入口 Worker。
//   /city/…、/maps/…      静态文件（Little City 编辑器、各个小镇地图），直接由 Worker 给出
//   /ws/…                 WorkAdventure 的实时连接（WebSocket），转给容器的 3001 端口
//   /api/…                WorkAdventure back，去掉 /api 前缀后转给容器的 8080 端口
//   其余                   WorkAdventure play（网页和接口），转给容器的 3000 端口
// 整个小镇世界只有一个容器实例（名字固定为 "world"），所有人连进同一个实例，才能互相看见。
import { Container, getContainer, switchPort } from '@cloudflare/containers';

interface Env {
  ASSETS: Fetcher;
  WA: DurableObjectNamespace<WaContainer>;
  DOMAIN: string;
  START_ROOM_URL: string;
  SECRET_KEY: string;
}


export class WaContainer extends Container<Env> {
  defaultPort = 3000;
  requiredPorts = [3000, 3001, 8080];
  // 没人连接 2 小时后休眠；有人来时自动唤醒（冷启动约几十秒）。
  sleepAfter = '2h';
  enableInternet = true;

  constructor(ctx: DurableObjectState<{}>, env: Env) {
    super(ctx, env);
    const d = env.DOMAIN;
    this.envVars = {
      SECRET_KEY: env.SECRET_KEY,
      PUSHER_URL: `https://${d}/`,
      FRONT_URL: '/',
      PLAY_URL: `https://${d}`,
      START_ROOM_URL: env.START_ROOM_URL,
      ICON_URL: `https://${d}/icon`,
      MAP_STORAGE_API_TOKEN: 'unused-no-map-storage',
      INTERNAL_MAP_STORAGE_URL: 'http://127.0.0.1:3999',
      PUBLIC_MAP_STORAGE_URL: `https://${d}/map-storage`,
      ENABLE_MAP_EDITOR: 'false',
      ENABLE_OPENAPI_ENDPOINT: 'false',
      ENABLE_TUTORIAL: 'true',
      ENABLE_CHAT: 'true',
      ENABLE_CHAT_UPLOAD: 'false',
      ENABLE_CHAT_ONLINE_LIST: 'true',
      ENABLE_CHAT_DISCONNECTED_LIST: 'true',
      ENABLE_REPORT_ISSUES_MENU: 'false',
      DISABLE_ANONYMOUS: 'false',
      MAX_PER_GROUP: '4',
      MAX_USERNAME_LENGTH: '10',
      MAX_USERS_FOR_WEBRTC: '4',
      JITSI_URL: 'meet.jit.si',
      STUN_SERVER: 'stun:stun.l.google.com:19302',
      DEBUG_MODE: 'false',
      GRPC_VERBOSITY: 'ERROR',
      NODE_ENV: 'production',
    };
  }
}

const STATIC = ['/city/', '/maps/'];

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const p = url.pathname;
    if (p === '/city') return Response.redirect(`${url.origin}/city/`, 301);
    if (STATIC.some((s) => p.startsWith(s))) {
      const res = await env.ASSETS.fetch(req);
      // 地图要能被别的小镇（别的域名上的 WorkAdventure）读到
      const h = new Headers(res.headers);
      if (p.startsWith('/maps/')) h.set('Access-Control-Allow-Origin', '*');
      return new Response(res.body, { status: res.status, headers: h });
    }
    if (p.startsWith('/map-storage') || p.startsWith('/icon') || p.startsWith('/town-api')) {
      return new Response('not available on this deployment yet', { status: 404 });
    }
    const wa = getContainer(env.WA, 'world');
    if (p.startsWith('/ws/')) return wa.fetch(switchPort(req, 3001));
    if (p === '/api' || p.startsWith('/api/')) {
      const u = new URL(req.url);
      u.pathname = p.slice(4) || '/';
      return wa.fetch(switchPort(new Request(u, req), 8080));
    }
    // play 按 X-Forwarded-Proto 生成链接
    const fwd = new Request(req, { headers: new Headers(req.headers) });
    fwd.headers.set('X-Forwarded-Proto', 'https');
    return wa.fetch(switchPort(fwd, 3000));
  },
} satisfies ExportedHandler<Env>;

# community-town

一个社区一座小镇。各社区建自己的小镇，居民在里面散步、聊天、种菜、赶集，小镇之间有门可以串门，各镇特产不同，可以互相交易。

线上：**https://town.aastar.io**（全部跑在 Cloudflare 上：Workers + Durable Objects + R2）。整套代码 MIT 开源。

> 早期版本基于 WorkAdventure。它的许可证（AGPL-3.0 + Commons Clause）不允许拿来做收费托管服务，所以现在换成了自己写的运行时，只借鉴了它的架构思路，没有用它的代码。旧版本保存在 `wa-legacy` 分支。

## 目录

- `town/`：运行时（设计见 `docs/DESIGN-town-runtime.md`）
  - `worker/`：Cloudflare Worker。每座小镇一个 `TownRoom` Durable Object（WebSocket 同步、视野分区、成组、聊天、音视频信令、菜地，服务端校验移动）；一个全局 `Directory` Durable Object（账户、小镇、门、背包、集市、账本，SQLite）。
  - `client/`：Phaser 3 前端（首页、小镇、背包、集市、附近的人的音视频面板）。
  - `shared/`：前后端共用的协议、Tiled 地图解析、物品表。
  - `scripts/`：构建内置小镇地图、拷贝小镇编辑器。
  - `e2e/`：端到端测试（协议、双浏览器、社区流程）。
- `experiments/littlecity/`：把 [Little City](https://github.com/yaoderek/littlecity.io)（MIT）生成的小镇烘焙成可走的 Tiled 地图（前景遮挡、围栏、门、菜地）。
- `experiments/papercraft/`：用 [Papercraft](https://github.com/xikhar/papercraft)（MIT）做的立体纸艺小岛。
- `templates/island/`、`maps/`：像素岛模板和地图（CC0 素材 + 自绘图块）。
- `web/city/`：Little City 编辑器（构建后放在 `/city/`）。
- `manager/`：旧的小镇管理服务（基于 WorkAdventure，待移植到 Worker 的 `/api`）。

## 开发

```bash
cd town
pnpm install
# 先烘焙小城镇地图：experiments/littlecity/build.sh
pnpm build            # 前端 + 内置地图 + 小镇编辑器 → dist/public
cp .dev.vars.example worker/.dev.vars   # 如果没有：写 SECRET=<随机串> 和 ADMIN_TOKEN=<随机串>
pnpm dev              # wrangler dev，http://127.0.0.1:8787
pnpm test             # 单元测试
node e2e/protocol.mjs           # 协议端到端（两个玩家、成组、聊天、信令、菜地、集市、门）
node e2e/browser.mjs            # 双浏览器端到端（需要 playwright）
ADMIN_TOKEN=... node e2e/community.mjs   # 社区流程：申请、批准、建镇、上传、开门（只对本地跑）
```

部署：`wrangler secret put SECRET`、`wrangler secret put ADMIN_TOKEN`，然后 `pnpm deploy`。

## 社区接入（HTTP API）

1. `POST /api/applications {name, contact, note}` 申请。
2. 管理员 `POST /api/applications/:id/approve`（`Authorization: Bearer <ADMIN_TOKEN>`），得到社区密钥（只显示一次）。
3. `POST /api/towns {slug, name, specialty}`（`X-Api-Key: <社区密钥>`）建镇。
4. `PUT /api/towns/:slug/files/town.tmj` 及图块图片上传地图（Tiled JSON；约定见设计文档）。
5. `POST /api/doors {fromSlug, toSlug, entry}`，对方 `POST /api/doors/:id/accept`，两镇连通。

进入小镇：`https://town.aastar.io/t/<slug>`。

管理员把一块地恢复成无主（清理占用、处理纠纷）：`POST /api/admin/towns/:slug/plots/:plot/release`（`Authorization: Bearer <ADMIN_TOKEN>`）。地里的作物一起清掉，不退种子。

## 已知限制

- 登录目前是游客会话（起名字、选角色），还没接 OIDC 账户；游客注册没有限流，可能被刷新手包。
- 音视频是 P2P（Cloudflare 公共 STUN），没有 TURN，部分网络连不上；超过 4 人的小组不支持。以后换 Cloudflare Realtime SFU。
- 内置小镇不能和社区小镇互设门；社区小镇想通到内置小镇，只能在自己的地图里写单向出口 `/t/<slug>#<入口>`。
- 手机上还没有虚拟摇杆（可以点地面寻路）。

## 许可证

代码 MIT（`LICENSE`）。素材：Kenney、Ninja Adventure 为 CC0（见各目录 `CREDITS.md`）；Little City、Papercraft 为 MIT。

# Town Runtime：我们自己的简化版 WorkAdventure（设计）

状态：2026-12-09 定稿，MVP 照此实现。许可证 MIT。全部跑在 Cloudflare（Workers + Durable Objects + R2 + Static Assets）。

## 0. 原则

- **借鉴 WorkAdventure 的架构和协议思路，不复制它的代码**：WorkAdventure 是 AGPL-3.0 + Commons Clause，代码不能进本仓库。
- 地图沿用 Tiled 格式（`.tmj`）和 WorkAdventure 的属性约定：`collides`、`floorLayer`、`start` / `startLayer`、`exitUrl`、`#入口名`、`silent`。这些是数据格式约定，不是代码。这样已经烘焙好的地图不用改。
- 服务端不信任客户端：位置要做速度和碰撞检查，菜地和交易一律由服务端裁决。
- 能不做的先不做：不做 pusher 层、gRPC、Redis，不做地图编辑器、iframe 脚本 API，不做 OIDC（先用访客 + 签名令牌），不接 SFU（先用 P2P）。

## 1. 组件

```
浏览器（Vite + Phaser 3，MIT）
   │  HTTPS：/、/t/<slug>、/city/、/maps/…、/api/…
   │  WebSocket：/ws/<slug>?token=…
   ▼
Worker（town/worker/src/index.ts）——路由、鉴权、静态文件
   ├─ TownRoom Durable Object：一个小镇一个实例（idFromName(slug)）
   │    在线玩家、视野区块、靠近成组、聊天、WebRTC 信令、菜地（SQLite）
   ├─ Directory Durable Object：全局一个实例（idFromName("directory")）
   │    社区申请、小镇登记、门、用户背包、交易账本（SQLite）
   ├─ R2（桶 TOWN_FILES）：社区上传的小镇地图和图片 maps/<slug>/…
   └─ Static Assets：前端构建、内置小镇地图、Little City 编辑器（/city/）
```

对照 WorkAdventure：pusher + back + redis 合成一个 TownRoom DO。房间路由用 `idFromName` 代替它的 md5 取模。map-storage 由 R2 + 静态文件代替，admin API 由 Directory DO 代替。

## 2. 小镇与地图

- 小镇 slug：`^[a-z0-9][a-z0-9-]{1,30}$`。
- 地图地址：`/maps/<slug>/town.tmj`。Worker 先查 R2 的 `maps/<slug>/…`，没有再查静态文件。
- 进入地址：`/t/<slug>`，可带 `#入口名`。
- 门：`exitUrl` 的新写法是 `/t/<slug>#<入口>`。旧写法 `/_/global/<host>/maps/<slug>/<file>.tmj#入口` 和 `/~/<slug>/<file>.wam#入口` 由客户端和服务端的 `resolveExit()` 换算成 slug。
- 服务端解析地图（`town/shared/tmj.ts`，前后端共用）得到：
  - 宽高（以格计）、格大小 `tile`（32）。
  - 碰撞格位图：任何可见或隐藏图层里，只要有带 `collides=true` 的图块，该格就挡路。这一点和 WorkAdventure 一致，隐藏的层也算。
  - 入口表 `entries`：名字 → 格子列表。`start` 层，以及带 `startLayer=true` 的层，层名就是入口名。
  - 出口表 `exits`：带 `exitUrl` 的层，该层有图块的格子 → 目标地址。
  - 静音区 `silent`：带 `silent=true` 的层或 area 对象。
  - 地块 `plots`：名为 `plots` 的对象层，矩形对象的 `name` 是地块 id。可选属性 `kind`（garden 或 shop）。

## 3. 实时协议（JSON over WebSocket，类型在 town/shared/protocol.ts）

坐标单位是像素，取整数。方向 `d` 取 0 下、1 左、2 右、3 上。

客户端 → 服务端：

| t | 字段 | 说明 |
|---|---|---|
| `mv` | x, y, d, m(0/1), vp:[x0,y0,x1,y1] | 移动。移动中最多每 200ms 发一次；停下或转向时立即发。vp 是视口 |
| `chat` | text(≤300), scope:'town' 或 'group' | 聊天 |
| `sig` | to(玩家 id), data(任意，≤16KB) | WebRTC 信令，只能发给同组的人 |
| `plot` | op:'claim' 或 'plant' 或 'harvest', plot, item? | 菜地操作 |
| `emote` | e（一个 emoji） | 表情 |
| `ping` | | 心跳 |

服务端 → 客户端：

- `welcome`：`{you:{id,name,skin}, slug, mapUrl, spawn:{x,y,d}, plots:[...], online:number}`
- `b`（合批，每 100ms 发一次，空批不发）：`e: Ev[]`
  - `j` 进入视野：`{k:'j', id, name, skin, x, y, d, m}`
  - `m` 移动：`{k:'m', id, x, y, d, m}`
  - `l` 离开视野或下线：`{k:'l', id}`
  - `g` 你所在的组：`{k:'g', gid, members:[{id,name}]}`；`gid` 为 null 表示你已离组
  - `c` 聊天：`{k:'c', id, name, text, scope}`
  - `s` 信令：`{k:'s', from, data}`
  - `p` 地块变化：`{k:'p', plot:PlotState}`
  - `x` 位置纠正：`{k:'x', x, y}`，服务端拒绝了你的移动
  - `em` 表情：`{k:'em', id, e}`
  - `n` 通知：`{k:'n', text}`
- `err`：`{code, msg}`，随后断开

## 4. TownRoom DO

- 用 Hibernation WebSocket（`ctx.acceptWebSocket`）。每个连接的附件里记 `{id, name, skin, uid}`。
- **视野区块（借鉴 WA）**：区块边长 320px。每个连接记住当前视口覆盖的区块集合。服务端把视口裁到最多 12×12 个区块，非法值忽略。有人移动时，只推给视口覆盖其所在区块的连接。某人第一次进入你的视野发 `j`，离开发 `l`。
- **移动校验**：两次 `mv` 之间的位移不得超过 `速度上限 × 时间差 × 1.5 + 16px`，速度上限 240 px/s。目标格（脚下中点 `(x, y+8)` 所在格）不能是碰撞格。不合法就不采纳，并回 `x` 纠正。
- **合批**：事件先进各连接的待发队列，用 100ms 的 `setTimeout` 统一 flush。
- **靠近成组（借鉴 WA 的参数）**：
  - 落单两人相距 ≤64px 成组；加入已有组时，以组的质心为准，半径 ≤48px。
  - 每组上限 4 人。正在移动的人不加入别人。
  - 成员离质心超过 48px 就离组；只剩一人时组解散。
  - 处在静音区的人不入组。
  - 用空间哈希查找附近的人。
- **聊天**：`town` 发给全镇在线的人（MVP 规模小）；`group` 只发给同组成员。每人每 10 秒最多 8 条。
- **信令**：`sig` 只在同组成员之间转发。
- **菜地**：
  - `claim`：每人每镇最多 1 块，地块无主时才能认领。
  - `plant`：要求本人地块空着、背包里有该种子。DO 调 Directory 扣掉种子后，写入 `{plot, owner, crop, plantedAt}`。
  - 成熟时间由作物表决定（MVP 是 2 分钟到 10 分钟）。
  - `harvest`：成熟后可收，DO 调 Directory 给背包加上收获物，地块清空。
  - 地块状态存在 DO 的 SQLite 里，变化后用 `p` 事件广播给视野内的人。
- 空闲：所有连接断开后，内存状态随 DO 休眠释放。菜地在 SQLite 里，不会丢。

## 5. Directory DO（SQLite）与 HTTP API

表：`users(id, name, skin, created)`、`applications`、`communities(id, name, api_key_hash)`、`towns(slug, community_id, name, specialty, created)`、`doors(id, from_slug, to_slug, entry, status)`、`inventory(uid, item, qty)`、`offers(id, uid, give_item, give_qty, want_item, want_qty, town, status, created)`、`ledger(id, ts, uid, item, delta, reason)`。

令牌：`HMAC-SHA256(SECRET)` 签名的 `base64url(json).sig`，载荷 `{uid, name, exp}`。访客登录时只要一个名字（MVP）；以后加 OIDC。

| 方法 | 路径 | 谁能调 | 说明 |
|---|---|---|---|
| POST | /api/session | 任何人 | `{name, skin}` → `{token, user}`；新用户送新手种子包 |
| GET | /api/me | 用户 | 用户信息和背包 |
| GET | /api/towns | 任何人 | 小镇列表（slug、名字、特产、在线人数） |
| GET | /api/towns/:slug | 任何人 | 详情和门 |
| POST | /api/applications | 任何人 | 社区申请 |
| POST | /api/applications/:id/approve | 管理员（ADMIN_TOKEN） | 批准，返回社区 API key（只显示一次） |
| POST | /api/towns | 社区 key | `{slug, name, specialty}` 建镇 |
| PUT | /api/towns/:slug/files/*path | 社区 key | 上传地图文件到 R2，单个不超过 25MB，只允许 tmj、json、png、jpg、webp、js |
| POST | /api/doors | 社区 key | 申请从本镇到别的镇的门；对方 accept 后生效 |
| POST | /api/doors/:id/accept | 对方社区 key | |
| GET | /api/market | 任何人 | 公开的挂单 |
| POST | /api/market/offers | 用户 | 挂单：拿 give 换 want，挂单时冻结 give |
| POST | /api/market/offers/:id/take | 用户 | 成交，在 Directory 里原子完成，写账本 |
| POST | /api/market/offers/:id/cancel | 挂单人 | 撤单，解冻 |

特产：每个镇有一种特产种子（例如 `seed:tulip`）。在这个镇的菜地种它，收获更多。要拿到别镇的特产，只能去别镇的集市，或者通过交易。物品 id 的格式是 `seed:<作物>`、`crop:<作物>`、`stone:<种类>`、`fertilizer`。

## 6. 前端（town/client，Vite + Phaser 3）

- `/`：首页。列出小镇卡片，输入名字进入；有令牌就跳过。
- `/t/<slug>`：
  - Phaser 场景加载 `mapUrl` 的 tmj。图块集用内嵌的；动画图块要支持。
  - 图层顺序按 tmj：`floorLayer` 之前的层画在角色下面，之后的层画在角色上面，前景遮挡就靠这个。
  - 本地碰撞用 shared/tmj.ts 的碰撞格。
  - 操作：方向键、WASD 移动；点击地面用 A* 寻路走过去。
  - 角色：4 个方向的行走帧；别人的角色在两次更新之间插值。名字标签画在头顶。
  - 走进出口格就跳转：断开 WebSocket，加载新地图，连新房间。
  - 组：右下角显示组员视频。用 P2P mesh（原生 RTCPeerConnection，STUN 用 `stun:stun.cloudflare.com:3478`），默认摄像头和麦克风都关着，用户自己点开才申请权限。
  - 聊天框：全镇和小组两个标签。
  - 菜地：走到自己的地块，按空格弹出操作面板（认领、播种、收获）；地块上画作物精灵，显示生长阶段。
  - 背包和集市面板：显示物品，可以挂单、接单。
- `/city/`：Little City 编辑器，原样提供。
- 手机：先能看、能点地面走路，虚拟摇杆以后再做。

## 7. 目录结构

```
town/
  shared/      protocol.ts、tmj.ts（地图解析和碰撞）、items.ts（物品和作物表）、exits.ts——前后端共用，零依赖
  worker/      src/index.ts、room.ts、directory.ts、auth.ts；wrangler.jsonc；测试用 vitest
  client/      Vite + Phaser
  maps/        内置小镇（构建时从 experiments/ 收集）
```

## 8. MVP 验收

1. 打开 https://town.aastar.io/ 输入名字，进入 Little City 小镇。两个浏览器能互相看到对方走动。
2. 撞房子会停下。走到码头的门，到像素小岛；从像素小岛的门能回来。
3. 两人靠近会成组，组内能聊天；开摄像头后能 P2P 看到对方（无头测试只验证信令走通）。
4. 认领地块、播种、等成熟、收获；背包数量正确；刷新后状态还在。
5. 在集市挂单，另一个用户接单，两边背包和账本正确。
6. 社区 API：申请、批准、建镇、上传地图、开门，跑通。
7. 全部跑在 Cloudflare 上，这台 Mac 关掉也不受影响。

# 小镇管理服务（manager）

让获批的社区按模板创建自己的小镇地图、部署到**他们自己的** Cloudflare Pages、并与其他小镇互设门。
同一个服务同时提供 HTTP API 和 MCP（`/mcp`，Streamable HTTP），两者一一对应。

- 所有小镇跑在同一台 play 服务器（`HUB_URL`）上；小镇地址是 `<HUB_URL>/_/global/<pages 主机>/town.tmj`。
- 门的地址是站内绝对路径 `/_/global/<对方 pages 主机>/town.tmj#entry-<对方门位>`，不带 play 域名，所以换 `HUB_URL` 不用重新生成地图。
- **本服务不保存 Cloudflare 凭据。** 凭据只随 deploy 请求传入，用完即弃。因此设门、拆门、改配置之后，小镇会进入「有未部署的变更」状态，要由镇主自己再调一次 deploy 才上线；相关接口的返回里会用 `redeploy_required` 和 `note` 说明是哪些镇。

## 启动

### 随 compose 栈（线上用法）

`server/docker-compose.yaml` 里已有 `manager` 服务，对外路径 `https://<DOMAIN>/town-api`（MCP 在 `/town-api/mcp`）。

```bash
cd server
echo "TOWN_ADMIN_TOKEN=$(openssl rand -hex 32)" >> .env   # 只需做一次；不设的话管理员接口返回 503
docker compose -p community-town up -d --build manager    # 只动 manager 这一个容器
```

模板目录挂的是仓库里的 `templates/`（只读），数据在卷 `community-town_manager-data` 里。

### 本地开发

```bash
cd manager
pnpm install
HUB_URL=https://hub.example ADMIN_TOKEN=dev-admin TEMPLATES_DIR=../templates pnpm dev
```

想不碰 Cloudflare 就把流程走通，用假部署器的联调入口（deploy 直接返回 `<项目名>.pages.dev`，产物留在 `DATA_DIR/deployed/<项目名>/`）：

```bash
PORT=3000 ADMIN_TOKEN=dev-admin DATA_DIR=./data pnpm exec tsx test/dev-server.ts
```

## 环境变量

| 变量 | 必填 | 默认 | 说明 |
|---|---|---|---|
| `HUB_URL` | 是 | — | 共享 play 服务器地址，如 `https://xxx.trycloudflare.com`，不带路径。换了之后重启即可，已有小镇的访问地址自动跟着换 |
| `TEMPLATES_DIR` | 是 | 镜像内 `/templates` | 模板根目录，模板名即子目录名，子目录里必须有 `town.tmj` |
| `ADMIN_TOKEN` | 否 | 空 | 管理员令牌。为空时管理员接口一律 503（compose 里对应 `.env` 的 `TOWN_ADMIN_TOKEN`） |
| `DATA_DIR` | 否 | `./data`，镜像内 `/data` | SQLite 数据库 `manager.db` 所在目录 |
| `PORT` | 否 | `3000` | 监听端口 |

## 接口

鉴权一律用请求头 `Authorization: Bearer <令牌>`：管理员接口用 `ADMIN_TOKEN`，社区接口用批准时发的社区 API 密钥。
出错时返回 `{"error":{"code":"...","message":"..."}}`。

| 能力 | HTTP | MCP 工具 | 鉴权 |
|---|---|---|---|
| 申请资格 | `POST /applications` `{community_name, contact, purpose}` | `apply_for_town` | 无 |
| 查申请状态 | `GET /applications/:id`，查询码放请求头 `X-Lookup-Code`（或 `?code=`） | `get_application` | 查询码 |
| 列出申请（默认待审，`?status=approved\|rejected` 可换） | `GET /applications` | `list_applications` | 管理员 |
| 批准（返回社区 API 密钥，只出现这一次） | `POST /applications/:id/approve` | `approve_application` | 管理员 |
| 拒绝 | `POST /applications/:id/reject` `{reason?}` | `reject_application` | 管理员 |
| 创建小镇（一个密钥只能建一个） | `POST /towns` `{template, name, welcome?, notice?, learning_url}` | `create_town` | 社区密钥 |
| 查看自己的镇（部署状态、四个门位、收到的邀请） | `GET /towns/:id` | `get_town` | 该镇密钥 |
| 修改小镇（只传要改的字段） | `PATCH /towns/:id` | `update_town` | 该镇密钥 |
| 部署 | `POST /towns/:id/deploy` `{project_name}` + 请求头 `X-CF-API-Token`、`X-CF-Account-Id` | `deploy_town`（参数 `cf_api_token`、`cf_account_id`、`cf_project_name`） | 该镇密钥 + Cloudflare 凭据 |
| 小镇名录（只含已部署的镇） | `GET /towns` | `list_towns` | 无 |
| 发起设门 | `POST /towns/:id/doors` `{slot, target_town_id}` | `propose_door` | 该镇密钥 |
| 同意（指定我方门位） | `POST /doors/:id/accept` `{slot}` | `accept_door` | 被邀请镇的密钥 |
| 拒绝 | `POST /doors/:id/reject` | `reject_door` | 被邀请镇的密钥 |
| 拆门 / 撤回邀请 | `DELETE /doors/:id` | `remove_door` | 门两端任一方的密钥 |

另有 `GET /health`。

规则：

- 镇名最多 8 个汉字宽（全角字符算 1、半角算 0.6，约 13 个英文字母；再长招牌和门牌放不下）、欢迎语 200 字、公告 500 字，控制字符会被去掉（欢迎语和公告保留换行）；`learning_url` 必须是 `https://`。
- 每个镇 4 个门位（1–4）。发起设门时双方都必须已经部署过。发出的邀请在对方答复前占着发起方的门位。
- 小镇的 `deploy_status`：`never_deployed`（没部署过，不进名录）、`deployed`（线上是最新的）、`pending_changes`（有未部署的变更）。
- 改镇名、或换一个 Pages 项目部署，会让有门相连的邻居也进入 `pending_changes`（它们门上写着你的镇名和地址）。

### curl 全流程

```bash
API=https://<DOMAIN>/town-api        # 本地：http://localhost:3000
ADMIN_TOKEN=<管理员令牌>
j() { node -pe "JSON.parse(require('fs').readFileSync(0,'utf8'))$1"; }   # 从返回的 JSON 里取字段

# 1. 社区申请（无需鉴权），记下申请 id 和查询码
APP=$(curl -s -X POST $API/applications -H 'content-type: application/json' \
  -d '{"community_name":"山茶花社区","contact":"tea@example.com","purpose":"线上自习室"}')
APP_ID=$(echo "$APP" | j .id); CODE=$(echo "$APP" | j .lookup_code)
curl -s $API/applications/$APP_ID -H "x-lookup-code: $CODE"

# 2. 管理员查看并批准；返回里的 api_key 只出现这一次
curl -s $API/applications -H "authorization: Bearer $ADMIN_TOKEN"
KEY=$(curl -s -X POST $API/applications/$APP_ID/approve -H "authorization: Bearer $ADMIN_TOKEN" | j .api_key)

# 3. 社区建镇
TOWN=$(curl -s -X POST $API/towns -H "authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d '{"template":"island","name":"山茶花镇","welcome":"欢迎！","notice":"周六读书会","learning_url":"https://example.com/learn"}' | j .id)

# 4. 部署到社区自己的 Cloudflare Pages（凭据只走请求头，不会被保存）
curl -s -X POST $API/towns/$TOWN/deploy -H "authorization: Bearer $KEY" -H 'content-type: application/json' \
  -H "x-cf-api-token: $CF_API_TOKEN" -H "x-cf-account-id: $CF_ACCOUNT_ID" -d '{"project_name":"camellia-town"}'

# 5. 名录里找到别的镇，用我方 2 号门位发起设门
curl -s $API/towns
DOOR=$(curl -s -X POST $API/towns/$TOWN/doors -H "authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d '{"slot":2,"target_town_id":"<对方镇 id>"}' | j .door.id)

# 6. 对方镇主：看到邀请，用自己的 3 号门位同意（或 /reject 拒绝）
curl -s $API/towns/<对方镇 id> -H "authorization: Bearer <对方密钥>"          # incoming_proposals 里有门 id
curl -s -X POST $API/doors/$DOOR/accept -H "authorization: Bearer <对方密钥>" -H 'content-type: application/json' -d '{"slot":3}'

# 7. 双方各自再部署一次（重复第 4 步），门才真正打开

# 8. 改配置（之后同样要再部署）；拆门（任一方）
curl -s -X PATCH $API/towns/$TOWN -H "authorization: Bearer $KEY" -H 'content-type: application/json' -d '{"notice":"本周停课"}'
curl -s -X DELETE $API/doors/$DOOR -H "authorization: Bearer $KEY"
```

## MCP 接入

- 地址：`https://<DOMAIN>/town-api/mcp`（本地 `http://localhost:3000/mcp`），传输方式 Streamable HTTP，无状态（只支持 POST）。
- 鉴权：在 MCP 连接上带请求头 `Authorization: Bearer <管理员令牌 或 社区 API 密钥>`。`apply_for_town`、`get_application`、`list_towns` 不带也能用。
- `deploy_town` 的 Cloudflare 凭据走工具参数，同样不保存。

客户端配置示例（Claude Code 的 `.mcp.json`）：

```json
{
  "mcpServers": {
    "town": {
      "type": "http",
      "url": "https://<DOMAIN>/town-api/mcp",
      "headers": { "Authorization": "Bearer <社区 API 密钥>" }
    }
  }
}
```

命令行试一下：

```bash
pnpm dlx @modelcontextprotocol/inspector --cli https://<DOMAIN>/town-api/mcp --transport http --method tools/list
pnpm dlx @modelcontextprotocol/inspector --cli https://<DOMAIN>/town-api/mcp --transport http \
  --header "Authorization: Bearer <密钥>" --method tools/call --tool-name get_town --tool-arg town_id=<镇 id>
```

## Cloudflare 这一侧

- 镇主需要一个 Cloudflare API 令牌，权限 **Account → Cloudflare Pages → Edit**，外加 account id 和想用的 Pages 项目名（小写字母、数字、`-`）。
- 部署时：项目不存在就先 `wrangler pages project create <名> --production-branch main`，再 `wrangler pages deploy <目录> --project-name <名> --branch main`。凭据经子进程环境变量 `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` 传入；wrangler 的 HOME 指向一个临时目录，部署完连同它的日志一起删除。
- 项目名被别人占用时 Cloudflare 会给 `<名>-xxx.pages.dev` 这样的主机名，所以主机名以 Cloudflare 返回的为准，不是简单拼出来的。
- 产物里会生成 `_headers`（`/*` → `Access-Control-Allow-Origin: *`）：WorkAdventure 从 play 域名跨域加载地图，必须有这个头。
- 库里只记 Pages 主机名和上次部署时间。

### 真实部署实测

拿到令牌后一条命令验证真实部署链路（不经过 HTTP 服务，直接「生成地图 → 真实部署器 → 取回 town.tmj 检查 CORS 头」；**会在该账号下创建或更新这个 Pages 项目**）：

```bash
cd manager && pnpm install && \
CF_API_TOKEN=<令牌> CF_ACCOUNT_ID=<account id> CF_PROJECT=town-selftest \
HUB_URL=https://<DOMAIN> TEMPLATE_DIR=../templates/island pnpm run deploy:real
```

成功时最后会打印 `HTTP 200，Access-Control-Allow-Origin: *` 和可以直接在浏览器打开的小镇地址。`TEMPLATE_DIR` 不写就用测试用的最小模板。

## 模板

模板是 `TEMPLATES_DIR/<模板名>/` 下的一个自包含静态目录：`town.tmj` 加图片等，全部相对路径。生成 = 整个目录原样复制，只改写 `town.tmj`：

- 字符串占位符（解析 JSON 后替换所有字符串值，用户输入里出现的占位符不会被二次展开）：`{{town_name}}`、`{{welcome}}`、`{{notice}}`、`{{learning_url}}`、`{{door_N_label}}`、`{{door_N_url}}`（N=1..4）。`town.tmj` 以外的文件不做替换。
- 每个门位必须有四个图层：`door-N`、`entry-N`、`door-N-open`、`door-N-closed`（可以放在图层组里）。缺了会部署失败并指出缺哪个。
  - 已连通：`door-N` 的 `exitUrl` 填目标地址，标签为「去 <对方镇名>」，open 层可见，closed 层隐藏并清空瓦片。
  - 未连通：删掉 `door-N` 的 `exitUrl`，标签为空串，closed 层可见，open 层隐藏并清空瓦片。
  - 清空瓦片是因为 WorkAdventure 里隐藏图层的碰撞仍然生效（见 `templates/island/TEMPLATE.md`），所以这两个外观层的瓦片数据必须是未压缩的 CSV 数组。
- 文字里带占位符的文字对象（招牌、门牌），如果有 `pixelsize` 和 `width`，生成时会把字号调小到一行放得下（不放大，最小 10px）。

要改「门开/关时长什么样」只改 `src/mapgen.ts` 的 `applyDoorSlot`；要改门地址的写法只改同文件的 `doorTargetUrl`。

## 测试

```bash
pnpm test            # vitest：全流程、鉴权、凭据不落库不落日志、输入校验、MCP
pnpm run typecheck
docker build -t town-manager .
```

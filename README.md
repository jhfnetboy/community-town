# community-town

一个社区一座小镇：基于 [WorkAdventure](https://github.com/workadventure/workadventure) v1.35.3 的自托管演示。

- `server/`：Docker Compose 栈（官方镜像，单域名 + 路径路由，只监听 `127.0.0.1:8930`，由 Cloudflare Tunnel 在公网终结 HTTPS）。
- `maps/`：两张互通的地图（基于官方 map-starter-kit）：`town-a` 学习小镇、`town-b` 邻居小镇。
- `templates/island/`：像素风小岛模板（CC0 素材 + 自绘图块），带 4 个门位，占位符和门位说明见其中的 `TEMPLATE.md`。
- `manager/`：小镇管理服务（HTTP API + MCP）：申请、审批、按模板建镇、部署到对方的 Cloudflare Pages、镇与镇互设门。用法见 `manager/README.md`，线上入口 `https://<DOMAIN>/town-api`（MCP 为 `/town-api/mcp`）。

- `experiments/papercraft/`：用 [Papercraft](https://github.com/xikhar/papercraft)（MIT）做立体纸艺风格小岛的三个实验：`island/` 实时 3D 场景，`island-bake/` 烘焙成可走的 WorkAdventure 地图，`live/` 在 WorkAdventure 上叠一层实时 3D 画面。截图见 `docs/screenshots/`。

## 启动

```bash
cd server
cp .env.example .env   # 填 DOMAIN（公网主机名，不带 https://），空着的密钥各填一个随机串（openssl rand -hex 32）
docker compose -p community-town up -d
cloudflared tunnel --no-autoupdate --url http://127.0.0.1:8930   # 临时地址，重启会变
```

换域名：改 `server/.env` 的 `DOMAIN=`，再执行一次 `docker compose -p community-town up -d`。

## 上传地图

```bash
cd maps
pnpm install
MAP_STORAGE_URL=https://<DOMAIN>/map-storage/ \
MAP_STORAGE_API_KEY=<server/.env 里的 MAP_STORAGE_AUTHENTICATION_TOKEN> \
UPLOAD_DIRECTORY=towns pnpm run upload
```

访问：`https://<DOMAIN>/~/towns/town-a.wam`、`https://<DOMAIN>/~/towns/town-b.wam`。

注意：上传会清空目标目录后替换。

## 已知限制

- 两张图目前在同一台服务器上，门用的是相对 `exitUrl`。跨不同服务器时，`exitUrl` 只会让当前服务器加载对方的地图文件，人并不会进入对方服务器；真正跨服需要整页跳转（脚本 `WA.nav.goToPage(...)`），尚未实测。
- 没有部署 TURN / LiveKit：气泡音视频走 P2P + 公共 STUN，部分网络下会连不上，超过 4 人的通话不支持。

## 许可证

地图 CC-BY-SA 3.0（`maps/LICENSE.map`），图块仅限用于 WorkAdventure 地图（`maps/LICENSE.assets`），代码 MIT（`maps/LICENSE.code`）。WorkAdventure 本体为 AGPL-3.0 + Commons Clause。

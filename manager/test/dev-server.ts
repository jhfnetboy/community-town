// 本地联调用：真实的 HTTP + MCP 服务，但部署器是假的（不碰 Cloudflare，直接返回 <项目名>.pages.dev，
// 并把生成的目录留在 DATA_DIR/deployed/<项目名>/ 方便查看）。不进镜像，生产入口是 src/index.ts。
import { cpSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { serve } from "@hono/node-server";
import { openDb } from "../src/db.js";
import { createApp } from "../src/http.js";
import { createService } from "../src/service.js";

const dataDir = resolve(process.env.DATA_DIR ?? "./data");
const port = Number(process.env.PORT ?? 3000);
mkdirSync(dataDir, { recursive: true });
const service = createService({
  db: openDb(join(dataDir, "manager.db")),
  hubUrl: process.env.HUB_URL ?? "https://hub.example",
  templatesDir: resolve(process.env.TEMPLATES_DIR ?? "test/fixtures/templates"),
  adminToken: process.env.ADMIN_TOKEN ?? "",
  deployer: async (req) => {
    cpSync(req.dir, join(dataDir, "deployed", req.projectName), { recursive: true });
    return { pagesHost: `${req.projectName}.pages.dev` };
  },
});
serve({ fetch: createApp(service).fetch, port }, () => console.log(`假部署器联调服务：端口 ${port}`));

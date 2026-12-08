import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { serve } from "@hono/node-server";
import { openDb } from "./db.js";
import { wranglerDeployer } from "./deployer.js";
import { createApp } from "./http.js";
import { createService } from "./service.js";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    console.error(`缺少环境变量 ${name}`);
    process.exit(1);
  }
  return value;
}

const hubUrl = requireEnv("HUB_URL");
if (!/^https?:\/\/[^/]+\/?$/.test(hubUrl)) {
  console.error("HUB_URL 应该是 https://主机名 的形式，不带路径");
  process.exit(1);
}
const templatesDir = resolve(requireEnv("TEMPLATES_DIR"));
const dataDir = resolve(process.env.DATA_DIR ?? "./data");
const port = Number(process.env.PORT ?? 3000);
const adminToken = process.env.ADMIN_TOKEN ?? "";
if (!adminToken) console.warn("警告：没有设置 ADMIN_TOKEN，管理员接口（列出/批准/拒绝申请）将返回 503");

mkdirSync(dataDir, { recursive: true });
const db = openDb(join(dataDir, "manager.db"));
const service = createService({ db, hubUrl, templatesDir, adminToken, deployer: wranglerDeployer });

const server = serve({ fetch: createApp(service).fetch, port }, () => {
  console.log(`小镇管理服务已启动：端口 ${port}，HUB_URL=${hubUrl}，模板目录 ${templatesDir}，数据目录 ${dataDir}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close(() => {
      db.close();
      process.exit(0);
    });
  });
}

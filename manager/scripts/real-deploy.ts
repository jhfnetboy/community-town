// 真实 Cloudflare Pages 部署实测（不经过 HTTP 服务，直接调用地图生成 + 真实部署器）。
// 用法见 README「真实部署实测」。会在你的 Cloudflare 账号下创建/更新一个 Pages 项目。
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { wranglerDeployer } from "../src/deployer.js";
import { generateTown, townUrl } from "../src/mapgen.js";

const apiToken = process.env.CF_API_TOKEN;
const accountId = process.env.CF_ACCOUNT_ID;
const projectName = process.env.CF_PROJECT;
if (!apiToken || !accountId || !projectName) {
  console.error("需要环境变量 CF_API_TOKEN、CF_ACCOUNT_ID、CF_PROJECT");
  process.exit(1);
}
const templateDir = resolve(process.env.TEMPLATE_DIR ?? "test/fixtures/templates/mini");
const hubUrl = (process.env.HUB_URL ?? "https://hub.example").replace(/\/+$/, "");

const work = await mkdtemp(join(tmpdir(), "town-real-"));
try {
  const site = join(work, "site");
  await generateTown(templateDir, site, {
    name: "实测小镇",
    welcome: "这是一次真实部署实测",
    notice: "",
    learningUrl: "https://example.com/",
    doors: {},
  });
  console.log(`已生成地图（模板 ${templateDir}），开始部署到 Pages 项目 ${projectName} …`);
  const { pagesHost } = await wranglerDeployer({ dir: site, projectName, apiToken, accountId });
  console.log(`部署完成：Pages 主机 ${pagesHost}`);

  const res = await fetch(`https://${pagesHost}/town.tmj`, { headers: { Origin: hubUrl } });
  const cors = res.headers.get("access-control-allow-origin");
  console.log(`GET https://${pagesHost}/town.tmj → HTTP ${res.status}，Access-Control-Allow-Origin: ${cors ?? "（无）"}`);
  console.log(`小镇地址：${townUrl(hubUrl, pagesHost)}`);
  if (!res.ok || cors !== "*") {
    console.error("失败：地图取不到，或没有 Access-Control-Allow-Origin: *（新项目的域名可能要等一两分钟才生效，可重跑一次）");
    process.exitCode = 1;
  }
} catch (err) {
  console.error(`失败：${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
} finally {
  await rm(work, { recursive: true, force: true });
}

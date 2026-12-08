// Cloudflare Pages 部署。凭据只活在这次调用的参数和子进程环境变量里。
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export interface DeployRequest {
  /** 要上传的静态目录 */
  dir: string;
  projectName: string;
  apiToken: string;
  accountId: string;
}

export type Deployer = (req: DeployRequest) => Promise<{ pagesHost: string }>;

/** 把凭据从任意文本里抹掉。 */
export function redact(text: string, secrets: string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret) out = out.split(secret).join("[已隐藏]");
  }
  return out;
}

const PRODUCTION_BRANCH = "main";
const WRANGLER_TIMEOUT_MS = 5 * 60 * 1000;

function wranglerBin(): string {
  const require = createRequire(import.meta.url);
  return join(dirname(require.resolve("wrangler/package.json")), "bin", "wrangler.js");
}

function runWrangler(args: string[], req: DeployRequest, home: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [wranglerBin(), ...args], {
      cwd: home,
      // 不继承本进程的环境：只给 wrangler 它需要的东西。HOME 指向临时目录，wrangler 的日志和缓存随后一起删掉。
      env: {
        PATH: process.env.PATH ?? "",
        HOME: home,
        XDG_CONFIG_HOME: join(home, ".config"),
        CI: "true",
        WRANGLER_SEND_METRICS: "false",
        CLOUDFLARE_API_TOKEN: req.apiToken,
        CLOUDFLARE_ACCOUNT_ID: req.accountId,
      },
      stdio: ["ignore", "pipe", "pipe"],
      timeout: WRANGLER_TIMEOUT_MS,
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.on("error", (err) => reject(new Error(`无法启动 wrangler：${err.message}`)));
    child.on("close", (code, signal) => {
      if (code === 0) return resolve();
      // eslint-disable-next-line no-control-regex
      const tail = output.replace(/\x1b\[[0-9;]*m/g, "").trim().slice(-600);
      reject(new Error(`wrangler ${args.slice(0, 3).join(" ")} 失败（${signal ?? `退出码 ${code}`}）：${tail}`));
    });
  });
}

/** 查 Pages 项目的 *.pages.dev 主机名；项目不存在返回 null。 */
async function fetchPagesHost(req: DeployRequest): Promise<string | null> {
  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${req.accountId}/pages/projects/${req.projectName}`,
    { headers: { Authorization: `Bearer ${req.apiToken}` }, signal: AbortSignal.timeout(30_000) },
  );
  if (res.status === 404) return null;
  if (res.status === 400 || res.status === 401 || res.status === 403) {
    throw new Error(
      `Cloudflare 拒绝了这组凭据（HTTP ${res.status}）。请确认 API 令牌有效、带「Account > Cloudflare Pages > Edit」权限，且 account id 正确。`,
    );
  }
  if (!res.ok) throw new Error(`查询 Pages 项目失败（HTTP ${res.status}）`);
  const body = (await res.json()) as { result?: { subdomain?: string } };
  const host = body.result?.subdomain;
  if (!host) throw new Error("Cloudflare 没有返回 Pages 项目的主机名");
  return host;
}

/** 真实部署器：项目不存在就先建，再用 wrangler 上传目录，返回 <project>.pages.dev 主机名。 */
export const wranglerDeployer: Deployer = async (req) => {
  const secrets = [req.apiToken, req.accountId];
  const home = await mkdtemp(join(tmpdir(), "town-wrangler-"));
  try {
    let host = await fetchPagesHost(req);
    if (host === null) {
      await runWrangler(
        ["pages", "project", "create", req.projectName, "--production-branch", PRODUCTION_BRANCH],
        req,
        home,
      );
      host = await fetchPagesHost(req);
      if (host === null) throw new Error("Pages 项目创建后仍然查不到");
    }
    await runWrangler(
      ["pages", "deploy", req.dir, "--project-name", req.projectName, "--branch", PRODUCTION_BRANCH, "--commit-dirty=true"],
      req,
      home,
    );
    return { pagesHost: host };
  } catch (err) {
    // 重新抛一个只带脱敏文本的错误，原始错误对象（可能带环境变量、URL）不外传。
    throw new Error(redact(err instanceof Error ? err.message : String(err), secrets));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
};

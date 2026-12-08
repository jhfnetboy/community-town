import { mkdtempSync, readdirSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Hono } from "hono";
import { openDb } from "../src/db.js";
import type { Deployer, DeployRequest } from "../src/deployer.js";
import { createApp } from "../src/http.js";
import { createService } from "../src/service.js";

export const TEMPLATES_DIR = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "templates");
export const HUB = "https://hub.example.test";
export const ADMIN = "admin-token-for-tests";
export const CF_TOKEN = "FAKE-cf-token-9f8e7d6c5b4a39281706";
export const CF_ACCOUNT = "0123456789abcdef0123456789abcdef";

interface Layer {
  name: string;
  visible?: boolean;
  data?: number[];
  properties?: { name: string; value: unknown }[];
  layers?: Layer[];
  objects?: { name: string; width?: number; text?: { text: string; pixelsize?: number } }[];
}
export interface TownMap {
  properties: { name: string; value: unknown }[];
  layers: Layer[];
}

export function layer(map: TownMap, name: string): Layer {
  const walk = (layers: Layer[]): Layer | undefined => {
    for (const l of layers) {
      if (l.name === name) return l;
      const found = l.layers && walk(l.layers);
      if (found) return found;
    }
    return undefined;
  };
  const found = walk(map.layers);
  if (!found) throw new Error(`no layer ${name}`);
  return found;
}
/** 图层里非空瓦片的个数 */
export const tiles = (map: TownMap, name: string) => layer(map, name).data?.filter((gid) => gid !== 0).length;
/** 断言用：一个门位的外观。open = 开着的样子在、关着的样子连瓦片都没有；closed 反之。 */
export function doorLook(map: TownMap, n: number): "open" | "closed" | "broken" {
  const open = layer(map, `door-${n}-open`);
  const closed = layer(map, `door-${n}-closed`);
  const [o, c] = [tiles(map, `door-${n}-open`) ?? -1, tiles(map, `door-${n}-closed`) ?? -1];
  if (open.visible === true && o > 0 && closed.visible === false && c === 0) return "open";
  if (closed.visible === true && c > 0 && open.visible === false && o === 0) return "closed";
  return "broken";
}
export const prop = (l: Layer, name: string) => l.properties?.find((p) => p.name === name)?.value;
export const signObject = (map: TownMap, name: string) => layer(map, "signs").objects?.find((o) => o.name === name);
export const sign = (map: TownMap, name: string) => signObject(map, name)?.text?.text;

export interface Harness {
  app: Hono;
  dataDir: string;
  /** 每次部署时假部署器看到的东西，按 Pages 项目名记最后一次 */
  deployed: Map<string, { map: TownMap; headers: string; files: string[] }>;
  deployCalls: DeployRequest[];
  /** 设置后，下一次部署抛这个错 */
  failNext: { error?: Error };
  call(method: string, path: string, opts?: { token?: string; body?: unknown; headers?: Record<string, string> }): Promise<{ status: number; json: any; text: string }>;
  /** 申请并批准，返回社区密钥 */
  newKey(name: string): Promise<string>;
  /** 建镇并部署，返回 { key, id } */
  newDeployedTown(name: string, project: string): Promise<{ key: string; id: string }>;
  deploy(id: string, key: string, project: string): Promise<{ status: number; json: any; text: string }>;
  /** 数据目录下所有文件的内容拼在一起（含 WAL） */
  dataDirContents(): string;
}

export function createHarness(opts: { dataDir?: string; hubUrl?: string; adminToken?: string } = {}): Harness {
  const dataDir = opts.dataDir ?? mkdtempSync(join(tmpdir(), "town-test-"));
  const deployed: Harness["deployed"] = new Map();
  const deployCalls: DeployRequest[] = [];
  const failNext: Harness["failNext"] = {};

  const deployer: Deployer = async (req) => {
    deployCalls.push(req);
    if (failNext.error) {
      const err = failNext.error;
      failNext.error = undefined;
      throw err;
    }
    deployed.set(req.projectName, {
      map: JSON.parse(readFileSync(join(req.dir, "town.tmj"), "utf8")) as TownMap,
      headers: existsSync(join(req.dir, "_headers")) ? readFileSync(join(req.dir, "_headers"), "utf8") : "",
      files: readdirSync(req.dir).sort(),
    });
    return { pagesHost: `${req.projectName}.pages.dev` };
  };

  const db = openDb(join(dataDir, "manager.db"));
  const service = createService({
    db,
    hubUrl: opts.hubUrl ?? HUB,
    templatesDir: TEMPLATES_DIR,
    adminToken: opts.adminToken ?? ADMIN,
    deployer,
  });
  const app = createApp(service);

  const call: Harness["call"] = async (method, path, o = {}) => {
    const headers: Record<string, string> = { ...o.headers };
    if (o.token) headers.authorization = `Bearer ${o.token}`;
    if (o.body !== undefined) headers["content-type"] = "application/json";
    const res = await app.request(path, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* 非 JSON */
    }
    return { status: res.status, json, text };
  };

  const newKey: Harness["newKey"] = async (name) => {
    const applied = await call("POST", "/applications", { body: { community_name: name, contact: `${name}@example.test`, purpose: "测试" } });
    const approved = await call("POST", `/applications/${applied.json.id}/approve`, { token: ADMIN });
    return approved.json.api_key as string;
  };

  const deploy: Harness["deploy"] = (id, key, project) =>
    call("POST", `/towns/${id}/deploy`, {
      token: key,
      body: { project_name: project },
      headers: { "x-cf-api-token": CF_TOKEN, "x-cf-account-id": CF_ACCOUNT },
    });

  const newDeployedTown: Harness["newDeployedTown"] = async (name, project) => {
    const key = await newKey(name);
    const town = await call("POST", "/towns", {
      token: key,
      body: { template: "mini", name, welcome: `欢迎来到${name}`, notice: "周六读书会", learning_url: "https://learn.example.test/" },
    });
    await deploy(town.json.id, key, project);
    return { key, id: town.json.id as string };
  };

  const dataDirContents = () => {
    db.exec("PRAGMA wal_checkpoint(FULL)");
    return readdirSync(dataDir)
      .map((f) => readFileSync(join(dataDir, f)).toString("latin1"))
      .join("\n");
  };

  return { app, dataDir, deployed, deployCalls, failNext, call, newKey, newDeployedTown, deploy, dataDirContents };
}

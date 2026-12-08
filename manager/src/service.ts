// 业务函数。HTTP 路由和 MCP 工具都只是这一层的薄包装。
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { z } from "zod";
import { redact, type Deployer } from "./deployer.js";
import { DOOR_SLOTS, generateTown, textUnits, townUrl, type DoorLink, type TownMapInput } from "./mapgen.js";

export class AppError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 502 | 503,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface ServiceDeps {
  db: DatabaseSync;
  hubUrl: string;
  templatesDir: string;
  /** 为空时所有管理员接口返回 503 */
  adminToken: string;
  deployer: Deployer;
}

const REDEPLOY_NOTE =
  "本服务不保存 Cloudflare 凭据，无法代为重新部署：以上小镇的变更要等各自镇主再调用一次 deploy 才会上线。";

// ---------- 输入校验 ----------

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_EXCEPT_NEWLINE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g;

const line = (max: number, min = 1) =>
  z
    .string()
    .transform((s) => s.replace(CONTROL_CHARS, "").trim())
    .pipe(z.string().min(min).max(max));
const multiline = (max: number, min = 0) =>
  z
    .string()
    .transform((s) => s.replace(CONTROL_CHARS_EXCEPT_NEWLINE, "").trim())
    .pipe(z.string().min(min).max(max));

const httpsUrl = z
  .string()
  .max(500)
  .refine((s) => {
    try {
      return new URL(s).protocol === "https:";
    } catch {
      return false;
    }
  }, "必须是 https:// 开头的网址");

const slot = z.number().int().min(1).max(4);
const templateName = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/, "模板名只能含小写字母、数字、- 和 _");

const applySchema = z.object({
  community_name: line(60),
  contact: line(200),
  purpose: multiline(1000, 1),
});
/**
 * 镇名上限：折合 8 个汉字宽（全角算 1、半角算 0.6，约 13 个英文字母）。
 * 来自小岛模板的牌面尺寸：招牌宽 116px、门牌宽 104px，文字最小缩到 10px。
 * 8 个字宽时招牌 14px 放得下，门牌上的「去 <镇名>」（再加 1.6）10px 也放得下。
 */
const MAX_NAME_UNITS = 8;
const townName = line(40).refine((s) => textUnits(s) <= MAX_NAME_UNITS, {
  message: `太长：最多 ${MAX_NAME_UNITS} 个汉字（半角字符按 0.6 个算）`,
});

const townFields = {
  template: templateName,
  name: townName,
  welcome: multiline(200),
  notice: multiline(500),
  learning_url: httpsUrl,
};
const createTownSchema = z.object({ ...townFields, welcome: townFields.welcome.default(""), notice: townFields.notice.default("") });
const updateTownSchema = z.object(townFields).partial();
const cloudflareSchema = z.object({
  api_token: z.string().regex(/^[\x21-\x7e]{20,200}$/, "格式不对"),
  account_id: z.string().regex(/^[0-9a-f]{32}$/, "应为 32 位十六进制"),
  project_name: z.string().regex(/^[a-z0-9]([a-z0-9-]{0,56}[a-z0-9])?$/, "只能含小写字母、数字和 -，最长 58 位"),
});
const proposeDoorSchema = z.object({ slot, target_town_id: z.string().max(64) });
const acceptDoorSchema = z.object({ slot });

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input ?? {});
  if (result.success) return result.data;
  // 只报字段名和原因，不回显输入值。
  const detail = result.error.issues.map((i) => `${i.path.join(".") || "(请求体)"}：${i.message}`).join("；");
  throw new AppError(400, "invalid_input", `输入不合法——${detail}`);
}

// ---------- 行类型 ----------

interface ApplicationRow {
  id: string;
  community_name: string;
  contact: string;
  purpose: string;
  status: "pending" | "approved" | "rejected";
  lookup_code_hash: string;
  reject_reason: string | null;
  created_at: string;
  decided_at: string | null;
}
interface TownRow {
  id: string;
  application_id: string;
  template: string;
  name: string;
  welcome: string;
  notice: string;
  learning_url: string;
  play_base_url: string;
  pages_host: string | null;
  last_deployed_at: string | null;
  revision: number;
  deployed_revision: number | null;
  created_at: string;
}
interface DoorRow {
  id: string;
  from_town_id: string;
  from_slot: number;
  to_town_id: string;
  to_slot: number | null;
  status: "pending" | "accepted" | "rejected" | "removed";
  created_at: string;
  updated_at: string;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const newId = (prefix: string) => `${prefix}_${randomBytes(8).toString("hex")}`;
const now = () => new Date().toISOString();

function sameSecret(a: string, b: string): boolean {
  return timingSafeEqual(Buffer.from(sha256(a), "hex"), Buffer.from(sha256(b), "hex"));
}

export type Service = ReturnType<typeof createService>;

export function createService(deps: ServiceDeps) {
  const { db } = deps;
  const hubUrl = deps.hubUrl.replace(/\/+$/, "");
  const deploying = new Set<string>();

  const get = <T>(sql: string, ...params: SQLInputValue[]) => db.prepare(sql).get(...params) as T | undefined;
  const all = <T>(sql: string, ...params: SQLInputValue[]) => db.prepare(sql).all(...params) as T[];
  const run = (sql: string, ...params: SQLInputValue[]) => db.prepare(sql).run(...params);
  function tx<T>(fn: () => T): T {
    db.exec("BEGIN");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  // play_base_url 当前恒等于 HUB_URL：HUB_URL 换了（临时隧道地址会变），已有的镇跟着换。
  // 门的地址是不带域名的站内路径，所以地图不用重新生成。
  run("UPDATE towns SET play_base_url = ? WHERE play_base_url <> ?", hubUrl, hubUrl);

  // ---------- 鉴权 ----------

  function requireAdmin(token: string | undefined): void {
    if (!deps.adminToken) throw new AppError(503, "admin_disabled", "服务端没有配置 ADMIN_TOKEN，管理员接口不可用");
    if (!token || !sameSecret(token, deps.adminToken)) throw new AppError(401, "unauthorized", "需要管理员令牌");
  }

  function requireCommunity(token: string | undefined): ApplicationRow {
    const app = token
      ? get<ApplicationRow>("SELECT * FROM applications WHERE api_key_hash = ? AND status = 'approved'", sha256(token))
      : undefined;
    if (!app) throw new AppError(401, "unauthorized", "需要有效的社区 API 密钥");
    return app;
  }

  function requireTown(id: string): TownRow {
    const town = get<TownRow>("SELECT * FROM towns WHERE id = ?", id);
    if (!town) throw new AppError(404, "not_found", "没有这个小镇");
    return town;
  }

  function requireOwnedTown(token: string | undefined, townId: string): TownRow {
    const app = requireCommunity(token);
    const town = requireTown(townId);
    if (town.application_id !== app.id) throw new AppError(403, "forbidden", "这个小镇不属于当前密钥");
    return town;
  }

  function requireDoor(id: string): DoorRow {
    const door = get<DoorRow>("SELECT * FROM doors WHERE id = ?", id);
    if (!door) throw new AppError(404, "not_found", "没有这扇门");
    return door;
  }

  /** 当前密钥名下的镇 id（没有镇则为 undefined） */
  function ownTownId(token: string | undefined): string | undefined {
    const app = requireCommunity(token);
    return get<{ id: string }>("SELECT id FROM towns WHERE application_id = ?", app.id)?.id;
  }

  // ---------- 门位 ----------

  /** 一个镇已被占用的门位：自己发起且待定/已通的，加上别人发起且自己已同意的。 */
  function activeDoors(townId: string): DoorRow[] {
    return all<DoorRow>(
      `SELECT * FROM doors
       WHERE (from_town_id = ? AND status IN ('pending', 'accepted')) OR (to_town_id = ? AND status = 'accepted')`,
      townId,
      townId,
    );
  }

  const slotOf = (door: DoorRow, townId: string) => (door.from_town_id === townId ? door.from_slot : door.to_slot);

  function requireFreeSlot(townId: string, wanted: number): void {
    if (activeDoors(townId).some((d) => slotOf(d, townId) === wanted)) {
      throw new AppError(409, "slot_taken", `门位 ${wanted} 已被占用`);
    }
  }

  function bumpRevision(...townIds: string[]): void {
    for (const id of townIds) run("UPDATE towns SET revision = revision + 1 WHERE id = ?", id);
  }

  /** 与某镇有已通的门的镇：它们的地图里写着这个镇的名字和 Pages 主机名。 */
  function neighbourIds(townId: string): string[] {
    return activeDoors(townId)
      .filter((d) => d.status === "accepted")
      .map((d) => (d.from_town_id === townId ? d.to_town_id : d.from_town_id));
  }

  // ---------- 输出 ----------

  function redeployInfo(townIds: string[]) {
    const towns = [...new Set(townIds)].map(requireTown).filter((t) => t.pages_host !== null);
    return {
      redeploy_required: towns.map((t) => ({ town_id: t.id, town_name: t.name })),
      note: towns.length > 0 ? REDEPLOY_NOTE : "没有需要重新部署的小镇。",
    };
  }

  function deployStatus(town: TownRow) {
    if (town.pages_host === null) {
      return { deploy_status: "never_deployed", deploy_note: "尚未部署：调用 deploy 之后才会出现在名录里。" } as const;
    }
    if (town.deployed_revision !== town.revision) {
      return {
        deploy_status: "pending_changes",
        deploy_note: "有未部署的变更：线上仍是上次部署的内容，请镇主再调用一次 deploy。",
      } as const;
    }
    return { deploy_status: "deployed", deploy_note: "线上内容是最新的。" } as const;
  }

  function doorView(door: DoorRow) {
    const from = requireTown(door.from_town_id);
    const to = requireTown(door.to_town_id);
    return {
      id: door.id,
      status: door.status,
      from: { town_id: from.id, town_name: from.name, slot: door.from_slot },
      to: { town_id: to.id, town_name: to.name, slot: door.to_slot },
    };
  }

  /** 镇主视角的完整信息。 */
  function townView(town: TownRow) {
    const active = activeDoors(town.id);
    return {
      id: town.id,
      template: town.template,
      name: town.name,
      welcome: town.welcome,
      notice: town.notice,
      learning_url: town.learning_url,
      play_base_url: town.play_base_url,
      pages_host: town.pages_host,
      url: town.pages_host ? townUrl(town.play_base_url, town.pages_host) : null,
      last_deployed_at: town.last_deployed_at,
      ...deployStatus(town),
      door_slots: DOOR_SLOTS.map((n) => {
        const door = active.find((d) => slotOf(d, town.id) === n);
        if (!door) return { slot: n, state: "free" };
        const other = requireTown(door.from_town_id === town.id ? door.to_town_id : door.from_town_id);
        return {
          slot: n,
          state: door.status === "accepted" ? "connected" : "proposed",
          door_id: door.id,
          other_town: { id: other.id, name: other.name },
        };
      }),
      incoming_proposals: all<DoorRow>("SELECT * FROM doors WHERE to_town_id = ? AND status = 'pending'", town.id).map(
        doorView,
      ),
    };
  }

  function mapInput(town: TownRow): TownMapInput {
    const doors: Partial<Record<number, DoorLink>> = {};
    for (const door of activeDoors(town.id)) {
      if (door.status !== "accepted") continue;
      const mine = door.from_town_id === town.id;
      const other = requireTown(mine ? door.to_town_id : door.from_town_id);
      const mySlot = mine ? door.from_slot : door.to_slot;
      const otherSlot = mine ? door.to_slot : door.from_slot;
      // 门只有在对方也部署过（有 Pages 主机名）时才生效
      if (mySlot === null || otherSlot === null || other.pages_host === null) continue;
      doors[mySlot] = {
        targetName: other.name,
        targetPagesHost: other.pages_host,
        targetSlot: otherSlot,
      };
    }
    return { name: town.name, welcome: town.welcome, notice: town.notice, learningUrl: town.learning_url, doors };
  }

  function requireTemplate(name: string): string {
    const dir = join(deps.templatesDir, name);
    if (!existsSync(join(dir, "town.tmj"))) {
      const available = existsSync(deps.templatesDir)
        ? readdirSync(deps.templatesDir).filter((n) => existsSync(join(deps.templatesDir, n, "town.tmj")))
        : [];
      throw new AppError(400, "unknown_template", `没有模板「${name}」。可用模板：${available.join("、") || "（无）"}`);
    }
    return dir;
  }

  // ---------- 业务函数 ----------

  return {
    apply(input: unknown) {
      const data = parse(applySchema, input);
      const id = newId("app");
      const lookupCode = randomBytes(16).toString("base64url");
      run(
        "INSERT INTO applications (id, community_name, contact, purpose, lookup_code_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        id,
        data.community_name,
        data.contact,
        data.purpose,
        sha256(lookupCode),
        now(),
      );
      return {
        id,
        status: "pending" as const,
        lookup_code: lookupCode,
        note: "查询码只显示这一次，请保存好：之后凭申请 id + 查询码查询审核结果。",
      };
    },

    getApplication(id: string, lookupCode: string | undefined) {
      const app = get<ApplicationRow>("SELECT * FROM applications WHERE id = ?", id);
      if (!app || !lookupCode || !sameSecret(sha256(lookupCode), app.lookup_code_hash)) {
        throw new AppError(404, "not_found", "申请不存在，或查询码不对");
      }
      return {
        id: app.id,
        community_name: app.community_name,
        status: app.status,
        reject_reason: app.reject_reason,
        created_at: app.created_at,
        decided_at: app.decided_at,
      };
    },

    listApplications(token: string | undefined, status: unknown = "pending") {
      requireAdmin(token);
      const wanted = parse(z.enum(["pending", "approved", "rejected"]), status);
      return {
        applications: all<ApplicationRow>(
          `SELECT id, community_name, contact, purpose, status, reject_reason, created_at, decided_at
           FROM applications WHERE status = ? ORDER BY created_at`,
          wanted,
        ),
      };
    },

    approveApplication(token: string | undefined, id: string) {
      requireAdmin(token);
      const apiKey = `tk_${randomBytes(32).toString("base64url")}`;
      const { changes } = run(
        "UPDATE applications SET status = 'approved', api_key_hash = ?, decided_at = ? WHERE id = ? AND status = 'pending'",
        sha256(apiKey),
        now(),
        id,
      );
      if (changes === 0) throw new AppError(409, "not_pending", "没有这个待审申请（不存在，或已经处理过）");
      return {
        id,
        status: "approved" as const,
        api_key: apiKey,
        note: "社区 API 密钥只在这里明文出现一次，库里只存哈希，丢了无法找回。请转交给申请人。",
      };
    },

    rejectApplication(token: string | undefined, id: string, input: unknown) {
      requireAdmin(token);
      const { reason } = parse(z.object({ reason: multiline(500).optional() }), input);
      const { changes } = run(
        "UPDATE applications SET status = 'rejected', reject_reason = ?, decided_at = ? WHERE id = ? AND status = 'pending'",
        reason ?? null,
        now(),
        id,
      );
      if (changes === 0) throw new AppError(409, "not_pending", "没有这个待审申请（不存在，或已经处理过）");
      return { id, status: "rejected" as const };
    },

    createTown(token: string | undefined, input: unknown) {
      const app = requireCommunity(token);
      const data = parse(createTownSchema, input);
      requireTemplate(data.template);
      if (get("SELECT 1 FROM towns WHERE application_id = ?", app.id)) {
        throw new AppError(409, "town_exists", "一个密钥只能建一个小镇，这个密钥已经建过了");
      }
      const id = newId("town");
      run(
        `INSERT INTO towns (id, application_id, template, name, welcome, notice, learning_url, play_base_url, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        app.id,
        data.template,
        data.name,
        data.welcome,
        data.notice,
        data.learning_url,
        hubUrl,
        now(),
      );
      return townView(requireTown(id));
    },

    getTown(token: string | undefined, townId: string) {
      return townView(requireOwnedTown(token, townId));
    },

    updateTown(token: string | undefined, townId: string, input: unknown) {
      const town = requireOwnedTown(token, townId);
      const parsed = parse(updateTownSchema, input);
      const patch = Object.fromEntries(Object.entries(parsed).filter(([, v]) => v !== undefined)) as typeof parsed;
      const next = { ...town, ...patch };
      if (patch.template !== undefined) requireTemplate(patch.template);
      const changed = (["template", "name", "welcome", "notice", "learning_url"] as const).some(
        (key) => next[key] !== town[key],
      );
      // 镇名改了，邻居门上的「去 <镇名>」也过期了
      const affected = !changed ? [] : next.name !== town.name ? [town.id, ...neighbourIds(town.id)] : [town.id];
      tx(() => {
        run(
          "UPDATE towns SET template = ?, name = ?, welcome = ?, notice = ?, learning_url = ? WHERE id = ?",
          next.template,
          next.name,
          next.welcome,
          next.notice,
          next.learning_url,
          town.id,
        );
        bumpRevision(...affected);
      });
      return { town: townView(requireTown(town.id)), ...redeployInfo(affected) };
    },

    async deployTown(token: string | undefined, townId: string, cloudflare: unknown) {
      const town = requireOwnedTown(token, townId);
      const cf = parse(cloudflareSchema, cloudflare);
      const templateDir = requireTemplate(town.template);
      if (deploying.has(town.id)) throw new AppError(409, "deploy_in_progress", "这个小镇正在部署，请等它结束");
      deploying.add(town.id);
      const workDir = await mkdtemp(join(tmpdir(), "town-build-"));
      try {
        const siteDir = join(workDir, "site");
        await generateTown(templateDir, siteDir, mapInput(town));

        let pagesHost: string;
        try {
          ({ pagesHost } = await deps.deployer({
            dir: siteDir,
            projectName: cf.project_name,
            apiToken: cf.api_token,
            accountId: cf.account_id,
          }));
        } catch (err) {
          const message = redact(err instanceof Error ? err.message : String(err), [cf.api_token, cf.account_id]);
          throw new AppError(502, "deploy_failed", `部署失败：${message}`);
        }
        if (!/^[a-z0-9.-]{1,253}$/.test(pagesHost)) throw new AppError(502, "deploy_failed", "部署器返回了不合法的主机名");

        // 换了 Pages 项目：邻居门上写的还是旧地址
        const affected = town.pages_host !== null && town.pages_host !== pagesHost ? neighbourIds(town.id) : [];
        tx(() => {
          // 记下的是生成时读到的 revision：部署期间发生的变更仍会显示为「有未部署的变更」
          run(
            "UPDATE towns SET pages_host = ?, last_deployed_at = ?, deployed_revision = ? WHERE id = ?",
            pagesHost,
            now(),
            town.revision,
            town.id,
          );
          bumpRevision(...affected);
        });
        return { town: townView(requireTown(town.id)), ...redeployInfo(affected) };
      } finally {
        deploying.delete(town.id);
        await rm(workDir, { recursive: true, force: true });
      }
    },

    /** 公开名录：只含已部署的镇。 */
    listTowns() {
      const towns = all<TownRow>("SELECT * FROM towns WHERE pages_host IS NOT NULL ORDER BY created_at");
      return {
        towns: towns.map((t) => ({
          id: t.id,
          name: t.name,
          url: townUrl(t.play_base_url, t.pages_host as string),
          free_door_slots: DOOR_SLOTS.length - activeDoors(t.id).length,
        })),
      };
    },

    proposeDoor(token: string | undefined, townId: string, input: unknown) {
      const town = requireOwnedTown(token, townId);
      const data = parse(proposeDoorSchema, input);
      const target = requireTown(data.target_town_id);
      if (target.id === town.id) throw new AppError(400, "invalid_input", "不能给自己开门");
      if (town.pages_host === null) throw new AppError(409, "not_deployed", "你的小镇还没部署过，先 deploy 再设门");
      if (target.pages_host === null) throw new AppError(409, "not_deployed", "对方小镇还没部署过，暂时不能设门");
      requireFreeSlot(town.id, data.slot);
      const id = newId("door");
      const ts = now();
      run(
        "INSERT INTO doors (id, from_town_id, from_slot, to_town_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        id,
        town.id,
        data.slot,
        target.id,
        ts,
        ts,
      );
      return { door: doorView(requireDoor(id)), note: "已发出，等对方镇主同意。对方同意后双方都要重新 deploy，门才会真正打开。" };
    },

    acceptDoor(token: string | undefined, doorId: string, input: unknown) {
      const door = requireDoor(doorId);
      if (ownTownId(token) !== door.to_town_id) throw new AppError(403, "forbidden", "只有被邀请的小镇可以同意这扇门");
      const data = parse(acceptDoorSchema, input);
      if (door.status !== "pending") throw new AppError(409, "not_pending", "这扇门不在待同意状态");
      requireFreeSlot(door.to_town_id, data.slot);
      tx(() => {
        run("UPDATE doors SET status = 'accepted', to_slot = ?, updated_at = ? WHERE id = ?", data.slot, now(), door.id);
        bumpRevision(door.from_town_id, door.to_town_id);
      });
      return { door: doorView(requireDoor(door.id)), ...redeployInfo([door.from_town_id, door.to_town_id]) };
    },

    rejectDoor(token: string | undefined, doorId: string) {
      const door = requireDoor(doorId);
      if (ownTownId(token) !== door.to_town_id) throw new AppError(403, "forbidden", "只有被邀请的小镇可以拒绝这扇门");
      if (door.status !== "pending") throw new AppError(409, "not_pending", "这扇门不在待同意状态");
      run("UPDATE doors SET status = 'rejected', updated_at = ? WHERE id = ?", now(), door.id);
      return { door: doorView(requireDoor(door.id)) };
    },

    /** 拆门（或撤回还没被同意的邀请）：任一方都可以单方面做。 */
    removeDoor(token: string | undefined, doorId: string) {
      const door = requireDoor(doorId);
      const mine = ownTownId(token);
      if (mine !== door.from_town_id && mine !== door.to_town_id) {
        throw new AppError(403, "forbidden", "只有门两端的小镇可以拆这扇门");
      }
      if (door.status !== "pending" && door.status !== "accepted") {
        throw new AppError(409, "not_active", "这扇门已经不存在了");
      }
      const affected = door.status === "accepted" ? [door.from_town_id, door.to_town_id] : [];
      tx(() => {
        run("UPDATE doors SET status = 'removed', updated_at = ? WHERE id = ?", now(), door.id);
        bumpRevision(...affected);
      });
      return { door: doorView(requireDoor(door.id)), ...redeployInfo(affected) };
    },
  };
}

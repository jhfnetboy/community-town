import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN, CF_ACCOUNT, CF_TOKEN, HUB, createHarness, doorLook, layer, prop, sign, signObject, type Harness } from "./helpers.js";

let h: Harness;
let logs: string[];

beforeEach(() => {
  logs = [];
  const capture = (...args: unknown[]) => {
    logs.push(args.map((a) => (a instanceof Error ? `${a.stack}` : typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  };
  vi.spyOn(console, "log").mockImplementation(capture);
  vi.spyOn(console, "warn").mockImplementation(capture);
  vi.spyOn(console, "error").mockImplementation(capture);
  h = createHarness();
});
afterEach(() => vi.restoreAllMocks());

describe("完整流程", () => {
  it("申请 → 批准 → 建镇 → 部署 → 设门 → 同意 → 双方地图正确 → 拆门后恢复", async () => {
    // 申请
    const applied = await h.call("POST", "/applications", {
      body: { community_name: "山茶花社区", contact: "tea@example.test", purpose: "线上自习室" },
    });
    expect(applied.status).toBe(201);
    expect(applied.json.status).toBe("pending");
    const { id: appId, lookup_code: code } = applied.json;

    // 查状态：要查询码
    expect((await h.call("GET", `/applications/${appId}`)).status).toBe(404);
    expect((await h.call("GET", `/applications/${appId}?code=wrong`)).status).toBe(404);
    expect((await h.call("GET", `/applications/${appId}?code=${code}`)).json.status).toBe("pending");

    // 管理员列出并批准
    const pending = await h.call("GET", "/applications", { token: ADMIN });
    expect(pending.json.applications.map((a: any) => a.id)).toEqual([appId]);
    const approved = await h.call("POST", `/applications/${appId}/approve`, { token: ADMIN });
    expect(approved.status).toBe(200);
    const keyA: string = approved.json.api_key;
    expect(keyA).toMatch(/^tk_/);
    // 密钥只出现这一次：库里只有哈希；再批一次不会再给
    expect(h.dataDirContents()).not.toContain(keyA);
    expect((await h.call("POST", `/applications/${appId}/approve`, { token: ADMIN })).status).toBe(409);
    const status = await h.call("GET", `/applications/${appId}`, { headers: { "x-lookup-code": code } });
    expect(status.json.status).toBe("approved");
    expect(status.text).not.toContain(keyA);
    expect((await h.call("GET", "/applications", { token: ADMIN })).json.applications).toEqual([]);

    // 建镇
    const created = await h.call("POST", "/towns", {
      token: keyA,
      body: { template: "mini", name: "山茶花镇", welcome: "欢迎！", notice: "周六读书会", learning_url: "https://learn.example.test/a" },
    });
    expect(created.status).toBe(201);
    const townA: string = created.json.id;
    expect(created.json.play_base_url).toBe(HUB);
    expect(created.json.deploy_status).toBe("never_deployed");
    // 没部署的镇不进名录
    expect((await h.call("GET", "/towns")).json.towns).toEqual([]);

    // 部署
    const deployedA = await h.deploy(townA, keyA, "camellia-town");
    expect(deployedA.status).toBe(200);
    expect(deployedA.json.town.pages_host).toBe("camellia-town.pages.dev");
    expect(deployedA.json.town.url).toBe(`${HUB}/_/global/camellia-town.pages.dev/town.tmj`);
    expect(deployedA.json.town.deploy_status).toBe("deployed");
    expect(deployedA.json.town.last_deployed_at).toBeTruthy();
    expect(h.deployCalls[0]).toMatchObject({ projectName: "camellia-town", apiToken: CF_TOKEN, accountId: CF_ACCOUNT });
    const first = h.deployed.get("camellia-town")!;
    expect(first.files).toEqual(["_headers", "tiles.png", "town.tmj"]);
    expect(first.headers).toBe("/*\n  Access-Control-Allow-Origin: *\n");
    expect(sign(first.map, "title")).toBe("山茶花镇");
    expect(sign(first.map, "welcome")).toBe("欢迎！");
    expect(sign(first.map, "notice")).toBe("公告：周六读书会");
    expect(prop(layer(first.map, "learning"), "openWebsite")).toBe("https://learn.example.test/a");
    expect(JSON.stringify(first.map)).not.toContain("{{");

    // 第二个镇
    const b = await h.newDeployedTown("银杏镇", "ginkgo-town");
    const directory = await h.call("GET", "/towns");
    expect(directory.json.towns).toEqual([
      { id: townA, name: "山茶花镇", url: `${HUB}/_/global/camellia-town.pages.dev/town.tmj`, free_door_slots: 4 },
      { id: b.id, name: "银杏镇", url: `${HUB}/_/global/ginkgo-town.pages.dev/town.tmj`, free_door_slots: 4 },
    ]);

    // A 的 2 号门位 → B
    const proposed = await h.call("POST", `/towns/${townA}/doors`, { token: keyA, body: { slot: 2, target_town_id: b.id } });
    expect(proposed.status).toBe(201);
    const doorId: string = proposed.json.door.id;
    expect(proposed.json.door).toMatchObject({ status: "pending", from: { town_id: townA, slot: 2 }, to: { town_id: b.id, slot: null } });
    // 发起方的门位已占用；B 能看到邀请；邀请本身不改变地图
    expect((await h.call("GET", "/towns")).json.towns.map((t: any) => t.free_door_slots)).toEqual([3, 4]);
    const bView = await h.call("GET", `/towns/${b.id}`, { token: b.key });
    expect(bView.json.incoming_proposals.map((d: any) => d.id)).toEqual([doorId]);
    expect(bView.json.deploy_status).toBe("deployed");

    // B 用 3 号门位同意
    const accepted = await h.call("POST", `/doors/${doorId}/accept`, { token: b.key, body: { slot: 3 } });
    expect(accepted.status).toBe(200);
    expect(accepted.json.door).toMatchObject({ status: "accepted", to: { slot: 3 } });
    expect(accepted.json.redeploy_required.map((t: any) => t.town_id).sort()).toEqual([townA, b.id].sort());
    expect(accepted.json.note).toContain("再调用一次 deploy");
    for (const [id, key] of [[townA, keyA], [b.id, b.key]] as const) {
      const view = await h.call("GET", `/towns/${id}`, { token: key });
      expect(view.json.deploy_status).toBe("pending_changes");
    }
    expect((await h.call("GET", "/towns")).json.towns.map((t: any) => t.free_door_slots)).toEqual([3, 3]);

    // 双方重新部署，检查生成的地图
    expect((await h.deploy(townA, keyA, "camellia-town")).json.town.deploy_status).toBe("deployed");
    expect((await h.deploy(b.id, b.key, "ginkgo-town")).json.town.deploy_status).toBe("deployed");
    const mapA = h.deployed.get("camellia-town")!.map;
    const mapB = h.deployed.get("ginkgo-town")!.map;

    expect(prop(layer(mapA, "door-2"), "exitUrl")).toBe("/_/global/ginkgo-town.pages.dev/town.tmj#entry-3");
    expect(doorLook(mapA, 2)).toBe("open");
    expect(sign(mapA, "door-2-label")).toBe("去 银杏镇");
    expect(prop(layer(mapA, "entry-2"), "startLayer")).toBe(true);
    for (const n of [1, 3, 4]) {
      expect(layer(mapA, `door-${n}`).properties).toBeUndefined();
      expect(doorLook(mapA, n)).toBe("closed");
      expect(sign(mapA, `door-${n}-label`)).toBe("");
    }

    expect(prop(layer(mapB, "door-3"), "exitUrl")).toBe("/_/global/camellia-town.pages.dev/town.tmj#entry-2");
    expect(doorLook(mapB, 3)).toBe("open");
    expect(sign(mapB, "door-3-label")).toBe("去 山茶花镇");
    for (const n of [1, 2, 4]) {
      expect(layer(mapB, `door-${n}`).properties).toBeUndefined();
      expect(doorLook(mapB, n)).toBe("closed");
    }

    // B 单方面拆门
    const removed = await h.call("DELETE", `/doors/${doorId}`, { token: b.key });
    expect(removed.status).toBe(200);
    expect(removed.json.door.status).toBe("removed");
    expect(removed.json.redeploy_required).toHaveLength(2);
    expect((await h.call("GET", `/towns/${townA}`, { token: keyA })).json.deploy_status).toBe("pending_changes");
    expect((await h.call("DELETE", `/doors/${doorId}`, { token: keyA })).status).toBe(409);

    await h.deploy(townA, keyA, "camellia-town");
    await h.deploy(b.id, b.key, "ginkgo-town");
    for (const map of [h.deployed.get("camellia-town")!.map, h.deployed.get("ginkgo-town")!.map]) {
      for (const n of [1, 2, 3, 4]) {
        expect(layer(map, `door-${n}`).properties).toBeUndefined();
        expect(doorLook(map, n)).toBe("closed");
        expect(sign(map, `door-${n}-label`)).toBe("");
      }
    }
    expect((await h.call("GET", "/towns")).json.towns.map((t: any) => t.free_door_slots)).toEqual([4, 4]);
  });

  it("改配置后进入「有未部署的变更」；改镇名会连带邻居", async () => {
    const a = await h.newDeployedTown("甲镇", "town-a");
    const b = await h.newDeployedTown("乙镇", "town-b");
    const door = await h.call("POST", `/towns/${a.id}/doors`, { token: a.key, body: { slot: 1, target_town_id: b.id } });
    await h.call("POST", `/doors/${door.json.door.id}/accept`, { token: b.key, body: { slot: 1 } });
    await h.deploy(a.id, a.key, "town-a");
    await h.deploy(b.id, b.key, "town-b");

    // 只改公告：只有自己要重新部署
    const notice = await h.call("PATCH", `/towns/${a.id}`, { token: a.key, body: { notice: "新公告" } });
    expect(notice.json.town.deploy_status).toBe("pending_changes");
    expect(notice.json.redeploy_required).toEqual([{ town_id: a.id, town_name: "甲镇" }]);
    expect((await h.call("GET", `/towns/${b.id}`, { token: b.key })).json.deploy_status).toBe("deployed");

    // 没有实际变化：不算变更
    await h.deploy(a.id, a.key, "town-a");
    const noop = await h.call("PATCH", `/towns/${a.id}`, { token: a.key, body: { notice: "新公告" } });
    expect(noop.json.town.deploy_status).toBe("deployed");
    expect(noop.json.redeploy_required).toEqual([]);

    // 改镇名：邻居门上的字也要更新
    const renamed = await h.call("PATCH", `/towns/${a.id}`, { token: a.key, body: { name: "甲镇新名" } });
    expect(renamed.json.redeploy_required.map((t: any) => t.town_id).sort()).toEqual([a.id, b.id].sort());
    await h.deploy(b.id, b.key, "town-b");
    expect(sign(h.deployed.get("town-b")!.map, "door-1-label")).toBe("去 甲镇新名");

    // 换 Pages 项目：邻居门上的地址过期
    const moved = await h.deploy(a.id, a.key, "town-a-new");
    expect(moved.json.redeploy_required).toEqual([{ town_id: b.id, town_name: "乙镇" }]);
    await h.deploy(b.id, b.key, "town-b");
    expect(prop(layer(h.deployed.get("town-b")!.map, "door-1"), "exitUrl")).toBe("/_/global/town-a-new.pages.dev/town.tmj#entry-1");
  });

  it("HUB_URL 换了之后，已有的镇的访问地址跟着换，地图不用重新部署", async () => {
    const a = await h.newDeployedTown("甲镇", "town-a");
    const h2 = createHarness({ dataDir: h.dataDir, hubUrl: "https://new-hub.example.test/" });
    const view = await h2.call("GET", `/towns/${a.id}`, { token: a.key });
    expect(view.json.play_base_url).toBe("https://new-hub.example.test");
    expect(view.json.url).toBe("https://new-hub.example.test/_/global/town-a.pages.dev/town.tmj");
    expect(view.json.deploy_status).toBe("deployed");
    expect((await h2.call("GET", "/towns")).json.towns[0].url).toBe(view.json.url);
  });
});

describe("门位规则", () => {
  it("门位冲突、未部署、自连、拒绝、撤回", async () => {
    const a = await h.newDeployedTown("甲镇", "town-a");
    const b = await h.newDeployedTown("乙镇", "town-b");
    const cKey = await h.newKey("丙社区");
    const c = await h.call("POST", "/towns", { token: cKey, body: { template: "mini", name: "丙镇", learning_url: "https://c.example.test" } });

    const propose = (from: { id: string; key: string }, slot: unknown, target: string) =>
      h.call("POST", `/towns/${from.id}/doors`, { token: from.key, body: { slot, target_town_id: target } });

    expect((await propose(a, 1, a.id)).status).toBe(400);
    expect((await propose(a, 5, b.id)).status).toBe(400);
    expect((await propose(a, "1", b.id)).status).toBe(400);
    expect((await propose(a, 1, "town_nope")).status).toBe(404);
    expect((await propose(a, 1, c.json.id)).json.error.code).toBe("not_deployed");
    expect((await propose({ id: c.json.id, key: cKey }, 1, a.id)).json.error.code).toBe("not_deployed");

    const d1 = await propose(a, 1, b.id);
    expect(d1.status).toBe(201);
    expect((await propose(a, 1, b.id)).json.error.code).toBe("slot_taken");

    // B 拒绝：A 的 1 号门位释放，地图没变所以不用重新部署
    const rejected = await h.call("POST", `/doors/${d1.json.door.id}/reject`, { token: b.key });
    expect(rejected.json.door.status).toBe("rejected");
    expect((await h.call("GET", `/towns/${a.id}`, { token: a.key })).json.deploy_status).toBe("deployed");
    expect((await h.call("POST", `/doors/${d1.json.door.id}/accept`, { token: b.key, body: { slot: 1 } })).status).toBe(409);

    // 两扇门不能落在 B 的同一个门位
    const d2 = await propose(a, 1, b.id);
    const d3 = await propose(a, 2, b.id);
    expect((await h.call("POST", `/doors/${d2.json.door.id}/accept`, { token: b.key, body: { slot: 4 } })).status).toBe(200);
    expect((await h.call("POST", `/doors/${d3.json.door.id}/accept`, { token: b.key, body: { slot: 4 } })).json.error.code).toBe("slot_taken");

    // A 撤回还没被同意的邀请：不需要重新部署
    const withdrawn = await h.call("DELETE", `/doors/${d3.json.door.id}`, { token: a.key });
    expect(withdrawn.json.door.status).toBe("removed");
    expect(withdrawn.json.redeploy_required).toEqual([]);
    const aView = await h.call("GET", `/towns/${a.id}`, { token: a.key });
    expect(aView.json.door_slots.map((s: any) => s.state)).toEqual(["connected", "free", "free", "free"]);
  });
});

describe("鉴权", () => {
  it("管理员接口", async () => {
    const applied = await h.call("POST", "/applications", { body: { community_name: "x", contact: "y", purpose: "z" } });
    const key = await h.newKey("别的社区");
    for (const token of [undefined, "wrong", key]) {
      expect((await h.call("GET", "/applications", { token })).status).toBe(401);
      expect((await h.call("POST", `/applications/${applied.json.id}/approve`, { token })).status).toBe(401);
      expect((await h.call("POST", `/applications/${applied.json.id}/reject`, { token })).status).toBe(401);
    }
    // 拒绝之后查得到原因，且没有密钥
    const rejected = await h.call("POST", `/applications/${applied.json.id}/reject`, { token: ADMIN, body: { reason: "信息不全" } });
    expect(rejected.json).toEqual({ id: applied.json.id, status: "rejected" });
    const status = await h.call("GET", `/applications/${applied.json.id}?code=${applied.json.lookup_code}`);
    expect(status.json).toMatchObject({ status: "rejected", reject_reason: "信息不全" });
    expect((await h.call("POST", `/applications/${applied.json.id}/approve`, { token: ADMIN })).status).toBe(409);
  });

  it("没配 ADMIN_TOKEN 时管理员接口一律 503（空令牌也不行）", async () => {
    const closed = createHarness({ adminToken: "" });
    expect((await closed.call("GET", "/applications")).status).toBe(503);
    expect((await closed.call("GET", "/applications", { headers: { authorization: "Bearer " } })).status).toBe(503);
    expect((await closed.call("GET", "/applications", { token: "anything" })).status).toBe(503);
  });

  it("社区接口：无密钥、假密钥、管理员令牌、别人的密钥", async () => {
    const a = await h.newDeployedTown("甲镇", "town-a");
    const b = await h.newDeployedTown("乙镇", "town-b");
    const cKey = await h.newKey("丙社区"); // 有密钥但没有镇
    const body = { template: "mini", name: "新镇", learning_url: "https://x.example.test" };

    for (const token of [undefined, "tk_fake", ADMIN]) {
      expect((await h.call("POST", "/towns", { token, body })).status).toBe(401);
      expect((await h.call("GET", `/towns/${a.id}`, { token })).status).toBe(401);
      expect((await h.call("PATCH", `/towns/${a.id}`, { token, body: { name: "x" } })).status).toBe(401);
      expect((await h.deploy(a.id, token as string, "town-a")).status).toBe(401);
      expect((await h.call("POST", `/towns/${a.id}/doors`, { token, body: { slot: 1, target_town_id: b.id } })).status).toBe(401);
    }

    // 一个密钥只能建一个镇
    expect((await h.call("POST", "/towns", { token: a.key, body })).json.error.code).toBe("town_exists");

    // 别人的镇
    expect((await h.call("GET", `/towns/${a.id}`, { token: b.key })).status).toBe(403);
    expect((await h.call("PATCH", `/towns/${a.id}`, { token: b.key, body: { name: "被改了" } })).status).toBe(403);
    expect((await h.deploy(a.id, b.key, "town-a")).status).toBe(403);
    expect((await h.call("POST", `/towns/${a.id}/doors`, { token: b.key, body: { slot: 1, target_town_id: b.id } })).status).toBe(403);
    expect((await h.call("GET", `/towns/${a.id}`, { token: a.key })).json.name).toBe("甲镇");

    // 门：发起方不能替对方同意/拒绝；第三方什么都不能做；没密钥 401
    const door = await h.call("POST", `/towns/${a.id}/doors`, { token: a.key, body: { slot: 1, target_town_id: b.id } });
    const id = door.json.door.id;
    expect((await h.call("POST", `/doors/${id}/accept`, { token: a.key, body: { slot: 1 } })).status).toBe(403);
    expect((await h.call("POST", `/doors/${id}/reject`, { token: a.key })).status).toBe(403);
    for (const path of [`/doors/${id}/accept`, `/doors/${id}/reject`]) {
      expect((await h.call("POST", path, { token: cKey, body: { slot: 1 } })).status).toBe(403);
      expect((await h.call("POST", path, { body: { slot: 1 } })).status).toBe(401);
    }
    expect((await h.call("DELETE", `/doors/${id}`, { token: cKey })).status).toBe(403);
    expect((await h.call("DELETE", `/doors/${id}`)).status).toBe(401);
    expect((await h.call("DELETE", `/doors/${id}`, { token: ADMIN })).status).toBe(401);
    expect((await h.call("GET", `/towns/${b.id}`, { token: b.key })).json.incoming_proposals).toHaveLength(1);
  });

  it("被拒绝的申请拿不到密钥；部署缺 Cloudflare 凭据是 400", async () => {
    const a = await h.newDeployedTown("甲镇", "town-a");
    const calls = h.deployCalls.length;
    const missing = await h.call("POST", `/towns/${a.id}/deploy`, { token: a.key, body: { project_name: "town-a" } });
    expect(missing.status).toBe(400);
    expect(missing.json.error.message).toContain("api_token");
    const badProject = await h.call("POST", `/towns/${a.id}/deploy`, {
      token: a.key,
      body: { project_name: "--help" },
      headers: { "x-cf-api-token": CF_TOKEN, "x-cf-account-id": CF_ACCOUNT },
    });
    expect(badProject.status).toBe(400);
    expect(h.deployCalls.length).toBe(calls);
  });
});

describe("Cloudflare 凭据不落库、不落日志、不进错误信息", () => {
  it("成功和失败的部署之后，数据库文件、日志、响应里都搜不到", async () => {
    const a = await h.newDeployedTown("甲镇", "town-a");

    // 部署器抛出的错误里带着凭据（模拟 wrangler 把环境打印出来）
    h.failNext.error = new Error(`Authentication error [token ${CF_TOKEN}] for account ${CF_ACCOUNT}`);
    const failed = await h.deploy(a.id, a.key, "town-a");
    expect(failed.status).toBe(502);
    expect(failed.json.error.code).toBe("deploy_failed");
    expect(failed.json.error.message).toContain("Authentication error");
    expect(failed.text).not.toContain(CF_TOKEN);
    expect(failed.text).not.toContain(CF_ACCOUNT);

    // 格式不对的凭据：报错不回显输入
    const malformed = await h.call("POST", `/towns/${a.id}/deploy`, {
      token: a.key,
      body: { project_name: "town-a" },
      headers: { "x-cf-api-token": `${CF_TOKEN} with-space`, "x-cf-account-id": `${CF_ACCOUNT}zz` },
    });
    expect(malformed.status).toBe(400);
    expect(malformed.text).not.toContain(CF_TOKEN);
    expect(malformed.text).not.toContain(CF_ACCOUNT);

    const ok = await h.deploy(a.id, a.key, "town-a");
    expect(ok.status).toBe(200);
    expect(ok.text).not.toContain(CF_TOKEN);
    expect(ok.text).not.toContain(CF_ACCOUNT);
    const view = await h.call("GET", `/towns/${a.id}`, { token: a.key });
    expect(view.text).not.toContain(CF_TOKEN);
    expect(view.text).not.toContain(CF_ACCOUNT);

    // 确认这些检查不是空转：部署器确实收到了凭据，日志确实抓到了东西，库里确实有数据
    expect(h.deployCalls.at(-1)).toMatchObject({ apiToken: CF_TOKEN, accountId: CF_ACCOUNT });
    const logText = logs.join("\n");
    expect(logText).toContain(`POST /towns/${a.id}/deploy 502`);
    expect(logText).toContain(`POST /towns/${a.id}/deploy 200`);
    const stored = h.dataDirContents();
    expect(stored).toContain("town-a.pages.dev");

    expect(logText).not.toContain(CF_TOKEN);
    expect(logText).not.toContain(CF_ACCOUNT);
    expect(stored).not.toContain(CF_TOKEN);
    expect(stored).not.toContain(CF_ACCOUNT);
    // 社区密钥和查询码同样只存哈希
    expect(stored).not.toContain(a.key);
    expect(logText).not.toContain(a.key);
  });

  it("部署失败不改变已记录的状态", async () => {
    const a = await h.newDeployedTown("甲镇", "town-a");
    await h.call("PATCH", `/towns/${a.id}`, { token: a.key, body: { notice: "改了" } });
    h.failNext.error = new Error("boom");
    expect((await h.deploy(a.id, a.key, "other-project")).status).toBe(502);
    const view = await h.call("GET", `/towns/${a.id}`, { token: a.key });
    expect(view.json.pages_host).toBe("town-a.pages.dev");
    expect(view.json.deploy_status).toBe("pending_changes");
  });
});

describe("输入校验", () => {
  it("长度、控制字符、https", async () => {
    const key = await h.newKey("甲社区");
    const base = { template: "mini", name: "甲镇", learning_url: "https://x.example.test" };
    const create = (patch: Record<string, unknown>) => h.call("POST", "/towns", { token: key, body: { ...base, ...patch } });

    expect((await create({ learning_url: "http://x.example.test" })).status).toBe(400);
    expect((await create({ learning_url: "javascript:alert(1)" })).status).toBe(400);
    expect((await create({ learning_url: "not a url" })).status).toBe(400);
    expect((await create({ name: "字".repeat(41) })).status).toBe(400);
    // 镇名上限是 8 个汉字宽：再长招牌和门牌放不下
    const tooLong = await create({ name: "字".repeat(9) });
    expect(tooLong.status).toBe(400);
    expect(tooLong.json.error.message).toContain("最多 8 个汉字");
    expect((await create({ name: "Camellia Towns" })).status).toBe(400); // 14 × 0.6 = 8.4
    expect((await create({ name: "\u0007\u0000 " })).status).toBe(400);
    expect((await create({ welcome: "字".repeat(201) })).status).toBe(400);
    expect((await create({ notice: "字".repeat(501) })).status).toBe(400);
    expect((await create({ name: 42 })).status).toBe(400);
    expect((await create({ template: "../../etc" })).status).toBe(400);
    const unknown = await create({ template: "nope" });
    expect(unknown.json.error.code).toBe("unknown_template");
    expect(unknown.json.error.message).toContain("mini");
    expect((await h.call("POST", "/towns", { token: key, headers: { "content-type": "application/json" } })).status).toBe(400);

    const ok = await create({ name: " 甲\u0000镇\u001b[31m\n", welcome: "第一行\n第二行\u0007", notice: "\t公告\r\n" });
    expect(ok.status).toBe(201);
    expect(ok.json.name).toBe("甲镇[31m");
    expect(ok.json.welcome).toBe("第一行\n第二行");
    expect(ok.json.notice).toBe("公告");
    expect((await h.call("PATCH", `/towns/${ok.json.id}`, { token: key, body: { learning_url: "ftp://x" } })).status).toBe(400);
  });

  it("特殊字符按 JSON 正确转义；用户输入里的占位符不会被展开", async () => {
    const key = await h.newKey("甲社区");
    const name = `引"\\</镇>`;
    const welcome = `{{notice}} {{door_1_url}} "quoted" </script>\n换行 \\n 字面量`;
    const town = await h.call("POST", "/towns", {
      token: key,
      body: { template: "mini", name, welcome, notice: "{{town_name}}", learning_url: "https://x.example.test/?a=1&b=\"2\"" },
    });
    expect(town.status).toBe(201);
    expect((await h.deploy(town.json.id, key, "escape-town")).status).toBe(200);
    const map = h.deployed.get("escape-town")!.map; // 能 JSON.parse 就说明转义没坏
    expect(sign(map, "title")).toBe(name);
    expect(sign(map, "welcome")).toBe(welcome);
    expect(sign(map, "notice")).toBe("公告：{{town_name}}");
    expect(prop(layer(map, "learning"), "openWebsite")).toBe("https://x.example.test/?a=1&b=\"2\"");
    expect(map.properties.find((p) => p.name === "mapName")?.value).toBe(name);
  });

  it("镇名长了，招牌和门牌的字号自动调小到放得下", async () => {
    const a = await h.newDeployedTown("山茶花读书会小镇", "town-a"); // 8 个汉字，正好是上限
    const b = await h.newDeployedTown("乙镇", "town-b");
    const title = signObject(h.deployed.get("town-a")!.map, "title")!;
    expect(title.text).toMatchObject({ text: "山茶花读书会小镇", pixelsize: 14 }); // 116px ÷ 8 字
    expect(title.text!.pixelsize! * 8).toBeLessThanOrEqual(title.width!);
    // 短名字不放大，保持模板的 20px
    expect(signObject(h.deployed.get("town-b")!.map, "title")!.text!.pixelsize).toBe(20);

    const door = await h.call("POST", `/towns/${a.id}/doors`, { token: a.key, body: { slot: 1, target_town_id: b.id } });
    await h.call("POST", `/doors/${door.json.door.id}/accept`, { token: b.key, body: { slot: 1 } });
    await h.deploy(a.id, a.key, "town-a");
    await h.deploy(b.id, b.key, "town-b");
    // B 的门牌「去 山茶花读书会小镇」= 9.6 字宽，104px 的牌面要缩到 10px；A 的「去 乙镇」12px 就放得下
    const labelB = signObject(h.deployed.get("town-b")!.map, "door-1-label")!;
    expect(labelB.text).toMatchObject({ text: "去 山茶花读书会小镇", pixelsize: 10 });
    expect(labelB.text!.pixelsize! * 9.6).toBeLessThanOrEqual(labelB.width!);
    expect(signObject(h.deployed.get("town-a")!.map, "door-1-label")!.text).toMatchObject({ text: "去 乙镇", pixelsize: 12 });
    // 关着的门位：门牌是空串，字号不动
    expect(signObject(h.deployed.get("town-a")!.map, "door-2-label")!.text).toMatchObject({ text: "", pixelsize: 12 });
  });
});

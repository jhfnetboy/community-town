import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, expect, it } from "vitest";
import { ADMIN, CF_ACCOUNT, CF_TOKEN, HUB, createHarness, layer, prop, type Harness } from "./helpers.js";

/** 用 SDK 自带的客户端经 Streamable HTTP 连到 /mcp（fetch 直接打进 Hono app，不占端口）。 */
async function connect(h: Harness, token?: string): Promise<Client> {
  const client = new Client({ name: "test-client", version: "0.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL("http://manager.test/mcp"), {
    fetch: async (url, init) => h.app.request(url.toString(), init),
    requestInit: token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
  });
  await client.connect(transport);
  return client;
}

async function callTool(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as { type: string; text: string }[])[0]!.text;
  return { isError: result.isError === true, text, json: result.isError ? null : JSON.parse(text) };
}

describe("MCP", () => {
  it("列出的工具与接口一一对应", async () => {
    const client = await connect(createHarness());
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        "apply_for_town", "get_application", "list_applications", "approve_application", "reject_application",
        "create_town", "get_town", "update_town", "deploy_town", "list_towns",
        "propose_door", "accept_door", "reject_door", "remove_door",
      ].sort(),
    );
  });

  it("全流程走 MCP 工具，结果与 HTTP 接口一致", async () => {
    const h = createHarness();
    const anon = await connect(h);
    const admin = await connect(h, ADMIN);

    const applied = await callTool(anon, "apply_for_town", { community_name: "甲社区", contact: "a@example.test", purpose: "自习" });
    expect(applied.json.status).toBe("pending");
    const status = await callTool(anon, "get_application", { application_id: applied.json.id, lookup_code: applied.json.lookup_code });
    expect(status.json.status).toBe("pending");

    // 鉴权：匿名连接不能用管理员工具和社区工具
    const denied = await callTool(anon, "list_applications");
    expect(denied.isError).toBe(true);
    expect(denied.text).toContain("unauthorized");
    expect((await callTool(anon, "create_town", { template: "mini", name: "x", learning_url: "https://x.example.test" })).isError).toBe(true);

    expect((await callTool(admin, "list_applications")).json.applications).toHaveLength(1);
    const approved = await callTool(admin, "approve_application", { application_id: applied.json.id });
    const keyA: string = approved.json.api_key;
    const a = await connect(h, keyA);

    const town = await callTool(a, "create_town", { template: "mini", name: "甲镇", learning_url: "https://x.example.test" });
    expect(town.json.deploy_status).toBe("never_deployed");
    const cf = { cf_api_token: CF_TOKEN, cf_account_id: CF_ACCOUNT, cf_project_name: "mcp-a" };
    const deployed = await callTool(a, "deploy_town", { town_id: town.json.id, ...cf });
    expect(deployed.json.town.url).toBe(`${HUB}/_/global/mcp-a.pages.dev/town.tmj`);
    expect(deployed.text).not.toContain(CF_TOKEN);
    expect(h.deployCalls.at(-1)).toMatchObject({ projectName: "mcp-a", apiToken: CF_TOKEN, accountId: CF_ACCOUNT });

    // HTTP 建的镇和 MCP 建的镇在同一个名录里
    const b = await h.newDeployedTown("乙镇", "http-b");
    expect((await callTool(anon, "list_towns")).json.towns.map((t: any) => t.name)).toEqual(["甲镇", "乙镇"]);
    expect((await h.call("GET", "/towns")).json).toEqual((await callTool(anon, "list_towns")).json);

    const bClient = await connect(h, b.key);
    const door = await callTool(a, "propose_door", { town_id: town.json.id, slot: 4, target_town_id: b.id });
    expect((await callTool(a, "accept_door", { door_id: door.json.door.id, slot: 1 })).text).toContain("forbidden");
    const accepted = await callTool(bClient, "accept_door", { door_id: door.json.door.id, slot: 1 });
    expect(accepted.json.redeploy_required).toHaveLength(2);
    expect((await callTool(a, "get_town", { town_id: town.json.id })).json.deploy_status).toBe("pending_changes");

    await callTool(a, "deploy_town", { town_id: town.json.id, ...cf });
    // 4 号门位在模板里放在图层组内
    expect(prop(layer(h.deployed.get("mcp-a")!.map, "door-4"), "exitUrl")).toBe("/_/global/http-b.pages.dev/town.tmj#entry-1");

    const updated = await callTool(a, "update_town", { town_id: town.json.id, notice: "新公告" });
    expect(updated.json.town.notice).toBe("新公告");
    expect(updated.json.town.name).toBe("甲镇");

    const removed = await callTool(a, "remove_door", { door_id: door.json.door.id });
    expect(removed.json.door.status).toBe("removed");

    // 失败的部署：工具返回 isError，文本里没有凭据
    h.failNext.error = new Error(`bad token ${CF_TOKEN} ${CF_ACCOUNT}`);
    const failed = await callTool(a, "deploy_town", { town_id: town.json.id, ...cf });
    expect(failed.isError).toBe(true);
    expect(failed.text).toContain("deploy_failed");
    expect(failed.text).not.toContain(CF_TOKEN);
    expect(failed.text).not.toContain(CF_ACCOUNT);
  });

  it("GET /mcp 返回 405（无状态，不开 SSE 长连接）", async () => {
    const h = createHarness();
    expect((await h.call("GET", "/mcp")).status).toBe(405);
  });
});

// MCP 工具：与 HTTP 接口一一对应，内部调用同一套业务函数。
// 鉴权沿用 MCP 连接的 Authorization: Bearer 请求头（管理员令牌或社区 API 密钥）。
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { AppError, type Service } from "./service.js";

async function respond(fn: () => unknown): Promise<CallToolResult> {
  try {
    return { content: [{ type: "text", text: JSON.stringify(await fn(), null, 2) }] };
  } catch (err) {
    if (err instanceof AppError) {
      return { isError: true, content: [{ type: "text", text: `${err.code}: ${err.message}` }] };
    }
    console.error("未预期的错误：", err);
    return { isError: true, content: [{ type: "text", text: "internal: 服务器内部错误" }] };
  }
}

const slot = z.number().int().min(1).max(4);
const NEEDS_KEY = "需要在 MCP 连接上带 Authorization: Bearer <社区 API 密钥>。";
const NEEDS_ADMIN = "需要在 MCP 连接上带 Authorization: Bearer <管理员令牌>。";
const REDEPLOY = "本服务不保存 Cloudflare 凭据，返回里的 redeploy_required 列出的小镇要各自再 deploy_town 一次变更才上线。";

export function buildMcpServer(service: Service, token: string | undefined): McpServer {
  const server = new McpServer({ name: "town-manager", version: "0.1.0" });

  server.registerTool(
    "apply_for_town",
    {
      description: "申请建镇资格。返回申请 id 和只显示一次的查询码。无需鉴权。",
      inputSchema: {
        community_name: z.string().describe("社区名"),
        contact: z.string().describe("联系方式"),
        purpose: z.string().describe("用途"),
      },
    },
    (args) => respond(() => service.apply(args)),
  );
  server.registerTool(
    "get_application",
    {
      description: "凭申请 id 和查询码查审核状态。无需鉴权。",
      inputSchema: { application_id: z.string(), lookup_code: z.string().describe("申请时返回的查询码") },
    },
    (args) => respond(() => service.getApplication(args.application_id, args.lookup_code)),
  );
  server.registerTool(
    "list_applications",
    {
      description: `列出申请，默认只列待审的。${NEEDS_ADMIN}`,
      inputSchema: { status: z.enum(["pending", "approved", "rejected"]).optional() },
    },
    (args) => respond(() => service.listApplications(token, args.status)),
  );
  server.registerTool(
    "approve_application",
    {
      description: `批准申请，并生成社区 API 密钥（只在本次返回里明文出现一次）。${NEEDS_ADMIN}`,
      inputSchema: { application_id: z.string() },
    },
    (args) => respond(() => service.approveApplication(token, args.application_id)),
  );
  server.registerTool(
    "reject_application",
    {
      description: `拒绝申请。${NEEDS_ADMIN}`,
      inputSchema: { application_id: z.string(), reason: z.string().optional() },
    },
    (args) => respond(() => service.rejectApplication(token, args.application_id, { reason: args.reason })),
  );

  server.registerTool(
    "create_town",
    {
      description: `按模板创建小镇（一个密钥只能建一个）。建完还要 deploy_town 才上线。${NEEDS_KEY}`,
      inputSchema: {
        template: z.string().describe("模板名"),
        name: z.string().describe("镇名，最多 8 个汉字（半角字符按 0.6 个算）"),
        welcome: z.string().optional().describe("欢迎语，最长 200 字"),
        notice: z.string().optional().describe("公告，最长 500 字"),
        learning_url: z.string().describe("学习角网址，必须是 https"),
      },
    },
    (args) => respond(() => service.createTown(token, args)),
  );
  server.registerTool(
    "get_town",
    {
      description: `查看自己小镇的完整状态：部署状态、四个门位、收到的设门邀请。${NEEDS_KEY}`,
      inputSchema: { town_id: z.string() },
    },
    (args) => respond(() => service.getTown(token, args.town_id)),
  );
  server.registerTool(
    "update_town",
    {
      description: `修改小镇，只传要改的字段。${REDEPLOY}${NEEDS_KEY}`,
      inputSchema: {
        town_id: z.string(),
        template: z.string().optional(),
        name: z.string().optional(),
        welcome: z.string().optional(),
        notice: z.string().optional(),
        learning_url: z.string().optional(),
      },
    },
    ({ town_id, ...patch }) => respond(() => service.updateTown(token, town_id, patch)),
  );
  server.registerTool(
    "deploy_town",
    {
      description:
        `生成地图并部署到镇主自己的 Cloudflare Pages。Cloudflare 凭据只用于这一次调用，不保存、不记日志。` +
        `API 令牌需要「Account > Cloudflare Pages > Edit」权限；项目不存在会自动创建。${NEEDS_KEY}`,
      inputSchema: {
        town_id: z.string(),
        cf_api_token: z.string().describe("Cloudflare API 令牌"),
        cf_account_id: z.string().describe("Cloudflare account id（32 位十六进制）"),
        cf_project_name: z.string().describe("Pages 项目名"),
      },
    },
    (args) =>
      respond(() =>
        service.deployTown(token, args.town_id, {
          api_token: args.cf_api_token,
          account_id: args.cf_account_id,
          project_name: args.cf_project_name,
        }),
      ),
  );
  server.registerTool(
    "list_towns",
    { description: "小镇名录：只含已部署的镇，给出名字、访问地址、空闲门位数。无需鉴权。", inputSchema: {} },
    () => respond(() => service.listTowns()),
  );

  server.registerTool(
    "propose_door",
    {
      description: `向另一个镇发起设门：用我方门位 slot 通往对方镇。双方都必须已部署过。${NEEDS_KEY}`,
      inputSchema: { town_id: z.string().describe("我方镇 id"), slot, target_town_id: z.string() },
    },
    ({ town_id, ...rest }) => respond(() => service.proposeDoor(token, town_id, rest)),
  );
  server.registerTool(
    "accept_door",
    {
      description: `同意一扇门，并指定我方用哪个门位。${REDEPLOY}${NEEDS_KEY}`,
      inputSchema: { door_id: z.string(), slot },
    },
    (args) => respond(() => service.acceptDoor(token, args.door_id, { slot: args.slot })),
  );
  server.registerTool(
    "reject_door",
    { description: `拒绝一扇门。${NEEDS_KEY}`, inputSchema: { door_id: z.string() } },
    (args) => respond(() => service.rejectDoor(token, args.door_id)),
  );
  server.registerTool(
    "remove_door",
    {
      description: `拆掉一扇门（或撤回还没被同意的邀请），门两端任一方都可以单方面做。${REDEPLOY}${NEEDS_KEY}`,
      inputSchema: { door_id: z.string() },
    },
    (args) => respond(() => service.removeDoor(token, args.door_id)),
  );

  return server;
}

export async function handleMcpRequest(service: Service, token: string | undefined, request: Request): Promise<Response> {
  const server = buildMcpServer(service, token);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(request);
}

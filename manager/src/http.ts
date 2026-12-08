import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { handleMcpRequest } from "./mcp.js";
import { AppError, type Service } from "./service.js";

function bearer(c: Context): string | undefined {
  return /^Bearer\s+(\S+)$/i.exec(c.req.header("authorization") ?? "")?.[1];
}

/** 请求体：没有或不是 JSON 对象时当作空对象，由业务层报缺字段。 */
async function body(c: Context): Promise<Record<string, unknown>> {
  const parsed: unknown = await c.req.json().catch(() => null);
  return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
}

export function createApp(service: Service): Hono {
  const app = new Hono();

  // 访问日志只记方法、路径（不带查询串）、状态码、耗时；请求头和请求体一律不记。
  app.use(async (c, next) => {
    const started = Date.now();
    await next();
    if (c.req.path !== "/health") {
      console.log(`${c.req.method} ${c.req.path} ${c.res.status} ${Date.now() - started}ms`);
    }
  });
  app.use(bodyLimit({ maxSize: 64 * 1024 }));

  app.onError((err, c) => {
    if (err instanceof AppError) {
      return c.json({ error: { code: err.code, message: err.message } }, err.status);
    }
    console.error("未预期的错误：", err);
    return c.json({ error: { code: "internal", message: "服务器内部错误" } }, 500);
  });
  app.notFound((c) => c.json({ error: { code: "not_found", message: "没有这个接口" } }, 404));

  app.get("/health", (c) => c.json({ status: "ok" }));

  app.post("/applications", async (c) => c.json(service.apply(await body(c)), 201));
  app.get("/applications", (c) => c.json(service.listApplications(bearer(c), c.req.query("status"))));
  app.get("/applications/:id", (c) =>
    c.json(service.getApplication(c.req.param("id"), c.req.header("x-lookup-code") ?? c.req.query("code"))),
  );
  app.post("/applications/:id/approve", (c) => c.json(service.approveApplication(bearer(c), c.req.param("id"))));
  app.post("/applications/:id/reject", async (c) =>
    c.json(service.rejectApplication(bearer(c), c.req.param("id"), await body(c))),
  );

  app.get("/towns", (c) => c.json(service.listTowns()));
  app.post("/towns", async (c) => c.json(service.createTown(bearer(c), await body(c)), 201));
  app.get("/towns/:id", (c) => c.json(service.getTown(bearer(c), c.req.param("id"))));
  app.patch("/towns/:id", async (c) => c.json(service.updateTown(bearer(c), c.req.param("id"), await body(c))));
  app.post("/towns/:id/deploy", async (c) => {
    const { project_name } = await body(c);
    return c.json(
      await service.deployTown(bearer(c), c.req.param("id"), {
        api_token: c.req.header("x-cf-api-token"),
        account_id: c.req.header("x-cf-account-id"),
        project_name,
      }),
    );
  });

  app.post("/towns/:id/doors", async (c) => c.json(service.proposeDoor(bearer(c), c.req.param("id"), await body(c)), 201));
  app.post("/doors/:id/accept", async (c) => c.json(service.acceptDoor(bearer(c), c.req.param("id"), await body(c))));
  app.post("/doors/:id/reject", (c) => c.json(service.rejectDoor(bearer(c), c.req.param("id"))));
  app.delete("/doors/:id", (c) => c.json(service.removeDoor(bearer(c), c.req.param("id"))));

  // MCP（Streamable HTTP，无状态）：每个请求一个新的 server + transport。
  app.post("/mcp", (c) => handleMcpRequest(service, bearer(c), c.req.raw));
  app.on(["GET", "DELETE"], "/mcp", (c) =>
    c.json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null }, 405),
  );

  return app;
}

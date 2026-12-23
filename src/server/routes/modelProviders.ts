import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { sendError } from "../httpErrors";
import { resolveAuthUser } from "../auth/session";
import type { CollaborationStore } from "../services/CollaborationStore";
import type { HostRuntimeContext, HostRuntimeRegistry } from "../services/HostRuntimeRegistry";
import { sanitizeModelError } from "../modelErrors";

const ProviderParams = z.object({ hostId: z.string().trim().min(1).max(120), providerId: z.string().trim().min(1).max(160) });
const ProviderDiscoveryBody = z.object({
  id: z.string().trim().regex(/^codex_manage_[a-z0-9_-]+$/).optional(),
  baseUrl: z.string().trim().url().max(500),
  apiKey: z.string().max(4000).optional()
});
const ProviderBody = z.object({
  id: z.string().trim().regex(/^codex_manage_[a-z0-9_-]+$/).optional(),
  name: z.string().trim().min(1).max(80),
  baseUrl: z.string().trim().url().max(500),
  models: z.array(z.string().trim().min(1).max(200)).min(1).max(100),
  wireApi: z.enum(["responses", "chat_completions"]).optional(),
  apiKey: z.string().max(4000).optional()
});

export function registerModelProviderRoutes(app: FastifyInstance, registry: HostRuntimeRegistry, collaborationStore?: CollaborationStore): void {
  app.get("/api/model-providers", async (request, reply) => handleList(request, reply, registry, collaborationStore, registry.getDefault()));
  app.post("/api/model-providers/discover", async (request, reply) => handleDiscover(request, reply, registry, collaborationStore, registry.getDefault()));
  app.post("/api/model-providers", async (request, reply) => handleSave(request, reply, registry, collaborationStore, registry.getDefault()));
  app.patch("/api/model-providers/:providerId", async (request, reply) => handleSave(request, reply, registry, collaborationStore, registry.getDefault()));
  app.delete("/api/model-providers/:providerId", async (request, reply) => handleDelete(request, reply, registry, collaborationStore, registry.getDefault()));
  app.post("/api/model-providers/:providerId/test", async (request, reply) => handleTest(request, reply, registry, collaborationStore, registry.getDefault()));

  app.get("/api/hosts/:hostId/model-providers", async (request, reply) => {
    const context = getHostContext(request, reply, registry);
    if (!context) return;
    return handleList(request, reply, registry, collaborationStore, context);
  });
  app.post("/api/hosts/:hostId/model-providers/discover", async (request, reply) => {
    const context = getHostContext(request, reply, registry);
    if (!context) return;
    return handleDiscover(request, reply, registry, collaborationStore, context);
  });
  app.post("/api/hosts/:hostId/model-providers", async (request, reply) => {
    const context = getHostContext(request, reply, registry);
    if (!context) return;
    return handleSave(request, reply, registry, collaborationStore, context);
  });
  app.patch("/api/hosts/:hostId/model-providers/:providerId", async (request, reply) => {
    const context = getHostContext(request, reply, registry);
    if (!context) return;
    return handleSave(request, reply, registry, collaborationStore, context);
  });
  app.delete("/api/hosts/:hostId/model-providers/:providerId", async (request, reply) => {
    const context = getHostContext(request, reply, registry);
    if (!context) return;
    return handleDelete(request, reply, registry, collaborationStore, context);
  });
  app.post("/api/hosts/:hostId/model-providers/:providerId/test", async (request, reply) => {
    const context = getHostContext(request, reply, registry);
    if (!context) return;
    return handleTest(request, reply, registry, collaborationStore, context);
  });
}

async function handleDiscover(request: FastifyRequest, reply: FastifyReply, _registry: HostRuntimeRegistry, collaborationStore: CollaborationStore | undefined, context: HostRuntimeContext) {
  if (!(await owner(request, reply, collaborationStore))) return;
  const body = ProviderDiscoveryBody.safeParse(request.body ?? {});
  if (!body.success) return sendError(reply, 400, "INVALID_MODEL_PROVIDER_DISCOVERY", "Provider API 地址或 Key 不正确", body.error.flatten());
  try { return reply.send(await context.modelProviderStore.discover(body.data)); }
  catch (error) { return sendError(reply, 400, "MODEL_PROVIDER_DISCOVERY_FAILED", sanitizeModelError(error)); }
}

async function handleList(request: FastifyRequest, reply: FastifyReply, _registry: HostRuntimeRegistry, collaborationStore: CollaborationStore | undefined, context: HostRuntimeContext) {
  if (!(await owner(request, reply, collaborationStore))) return;
  return reply.send({ providers: await context.modelProviderStore.list() });
}

async function handleSave(request: FastifyRequest, reply: FastifyReply, _registry: HostRuntimeRegistry, collaborationStore: CollaborationStore | undefined, context: HostRuntimeContext) {
  if (!(await owner(request, reply, collaborationStore))) return;
  const body = ProviderBody.safeParse(request.body ?? {});
  if (!body.success) return sendError(reply, 400, "INVALID_MODEL_PROVIDER", "Provider 配置不完整或格式不正确", body.error.flatten());
  const params = request.params && typeof request.params === "object" ? request.params as Record<string, unknown> : {};
  const providerId = typeof params.providerId === "string" ? params.providerId : body.data.id;
  try {
    const provider = await context.modelProviderStore.upsert({ ...body.data, ...(providerId ? { id: providerId } : {}) });
    let restartRequired = false;
    try {
      await context.runtime.reloadAppServer({ trigger: "manual", reason: "model_provider_changed" });
      context.modelCatalog.invalidate();
    } catch (error) {
      restartRequired = true;
      console.warn("[model-provider] saved but runtime reload is pending", sanitizeModelError(error));
    }
    return reply.status(providerId ? 200 : 201).send({ provider, restartRequired });
  } catch (error) {
    return sendError(reply, 400, "MODEL_PROVIDER_SAVE_FAILED", sanitizeModelError(error));
  }
}

async function handleDelete(request: FastifyRequest, reply: FastifyReply, _registry: HostRuntimeRegistry, collaborationStore: CollaborationStore | undefined, context: HostRuntimeContext) {
  if (!(await owner(request, reply, collaborationStore))) return;
  const params = ProviderParams.safeParse({ hostId: (request.params as Record<string, unknown>)?.hostId ?? "local", providerId: (request.params as Record<string, unknown>)?.providerId });
  if (!params.success) return sendError(reply, 400, "INVALID_MODEL_PROVIDER", "Provider ID 不正确");
  const deleted = await context.modelProviderStore.remove(params.data.providerId);
  if (!deleted) return sendError(reply, 404, "MODEL_PROVIDER_NOT_FOUND", "Provider 不存在");
  try {
    await context.runtime.reloadAppServer({ trigger: "manual", reason: "model_provider_removed" });
    context.modelCatalog.invalidate();
  } catch (error) {
    console.warn("[model-provider] deleted but runtime reload is pending", sanitizeModelError(error));
  }
  return reply.send({ deleted: true });
}

async function handleTest(request: FastifyRequest, reply: FastifyReply, _registry: HostRuntimeRegistry, collaborationStore: CollaborationStore | undefined, context: HostRuntimeContext) {
  if (!(await owner(request, reply, collaborationStore))) return;
  const params = request.params as Record<string, unknown>;
  const providerId = typeof params.providerId === "string" ? params.providerId : "";
  try { return reply.send(await context.modelProviderStore.test(providerId)); }
  catch (error) { return sendError(reply, 404, "MODEL_PROVIDER_TEST_FAILED", sanitizeModelError(error)); }
}

async function owner(request: FastifyRequest, reply: FastifyReply, collaborationStore?: CollaborationStore): Promise<boolean> {
  const user = await resolveAuthUser(request, collaborationStore);
  if (!user) { sendError(reply, 401, "UNAUTHENTICATED", "请先登录"); return false; }
  if (user.role !== "owner") { sendError(reply, 403, "OWNER_REQUIRED", "只有主用户可以管理模型 Provider"); return false; }
  return true;
}

function getHostContext(request: FastifyRequest, reply: FastifyReply, registry: HostRuntimeRegistry): HostRuntimeContext | null {
  const hostId = (request.params as Record<string, unknown> | undefined)?.hostId;
  const context = typeof hostId === "string" ? registry.get(hostId) : null;
  if (!context) { sendError(reply, 404, "HOST_NOT_FOUND", "主机不存在"); return null; }
  return context;
}

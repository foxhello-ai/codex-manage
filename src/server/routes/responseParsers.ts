import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { sendError } from "../httpErrors";
import { resolveAuthUser } from "../auth/session";
import type { CollaborationStore } from "../services/CollaborationStore";
import { ResponseParserStore } from "../services/ResponseParserStore";

const Params = z.object({ parserId: z.string().trim().min(1).max(160) });
const Field = z.object({
  tag: z.string().trim().regex(/^[A-Za-z_][A-Za-z0-9_.:-]*$/),
  label: z.string().trim().min(1).max(80),
  render: z.enum(["text", "badge", "datetime", "multiline"]).optional(),
  required: z.boolean().optional()
});
const Body = z.object({
  id: z.string().trim().regex(/^custom_[a-z0-9_-]+$/).optional(),
  name: z.string().trim().min(1).max(80),
  enabled: z.boolean().optional(),
  format: z.literal("xml").optional(),
  rootTag: z.string().trim().regex(/^[A-Za-z_][A-Za-z0-9_.:-]*$/),
  title: z.string().trim().max(120).nullable().optional(),
  fields: z.array(Field).min(1).max(50)
});

export function registerResponseParserRoutes(app: FastifyInstance, store: ResponseParserStore, collaborationStore?: CollaborationStore): void {
  app.get("/api/response-parsers", async (request, reply) => {
    if (!(await authenticated(request, reply))) return;
    return reply.send({ parsers: await store.list() });
  });
  app.post("/api/response-parsers", async (request, reply) => handleSave(request, reply, store, collaborationStore));
  app.patch("/api/response-parsers/:parserId", async (request, reply) => handleSave(request, reply, store, collaborationStore));
  app.delete("/api/response-parsers/:parserId", async (request, reply) => {
    if (!(await owner(request, reply, collaborationStore))) return;
    const params = Params.safeParse(request.params);
    if (!params.success) return sendError(reply, 400, "INVALID_RESPONSE_PARSER", "解析器 ID 不正确");
    try { return reply.send({ deleted: await store.remove(params.data.parserId) }); }
    catch (error) { return sendError(reply, 400, "RESPONSE_PARSER_DELETE_FAILED", error instanceof Error ? error.message : String(error)); }
  });
}

async function handleSave(request: FastifyRequest, reply: FastifyReply, store: ResponseParserStore, collaborationStore?: CollaborationStore) {
  if (!(await owner(request, reply, collaborationStore))) return;
  const body = Body.safeParse(request.body ?? {});
  if (!body.success) return sendError(reply, 400, "INVALID_RESPONSE_PARSER", "解析器 JSON 不完整或格式不正确", body.error.flatten());
  const parserId = typeof (request.params as Record<string, unknown> | undefined)?.parserId === "string"
    ? (request.params as Record<string, string>).parserId : body.data.id;
  try {
    const parser = await store.upsert({ ...body.data, enabled: body.data.enabled !== false, ...(parserId ? { id: parserId } : {}), format: "xml" });
    return reply.status(parserId ? 200 : 201).send({ parser });
  } catch (error) {
    return sendError(reply, 400, "RESPONSE_PARSER_SAVE_FAILED", error instanceof Error ? error.message : String(error));
  }
}

async function authenticated(request: FastifyRequest, reply: FastifyReply): Promise<boolean> {
  const user = await resolveAuthUser(request);
  if (!user) { sendError(reply, 401, "UNAUTHENTICATED", "请先登录"); return false; }
  return true;
}

async function owner(request: FastifyRequest, reply: FastifyReply, collaborationStore?: CollaborationStore): Promise<boolean> {
  const user = await resolveAuthUser(request);
  if (!user) { sendError(reply, 401, "UNAUTHENTICATED", "请先登录"); return false; }
  if (user.role !== "owner") { sendError(reply, 403, "FORBIDDEN", "只有主账号可以修改回复解析器"); return false; }
  void collaborationStore;
  return true;
}

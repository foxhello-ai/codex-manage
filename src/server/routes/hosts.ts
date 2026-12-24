import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createReadStream } from "node:fs";
import { mkdir, realpath, stat, writeFile } from "node:fs/promises";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { resolveAuthUser } from "../auth/session";
import { sendError } from "../httpErrors";
import { ModelDomainError, sanitizeModelError } from "../modelErrors";
import type { CollaborationStore } from "../services/CollaborationStore";
import type { CreateHostInput, HostRuntimeContext, HostRuntimeRegistry, SshConnectionInput } from "../services/HostRuntimeRegistry";
import type { SessionPermissionMode, SessionSummary, SessionBranchMode, UserIdentity } from "../../shared/models";
import { stripAmbientBrowserContext } from "../../shared/messageText";

const HostParams = z.object({ hostId: z.string().trim().min(1).max(120) });
const CreateHostBody = z.object({
  name: z.string().trim().min(1).max(120),
  sshAlias: z.string().trim().regex(/^[A-Za-z0-9_.@:-]+$/).max(255).optional(),
  sshHost: z.string().trim().regex(/^[A-Za-z0-9_.:\[\]-]+$/).max(255).optional(),
  sshPort: z.number().int().min(1).max(65535).optional(),
  sshUser: z.string().trim().regex(/^[A-Za-z0-9_.@-]+$/).max(255).optional(),
  sshAuthMethod: z.enum(["config", "password", "private_key"]).optional(),
  sshPassword: z.string().max(4096).optional(),
  sshPrivateKey: z.string().max(20000).optional(),
  remoteCodexCliPath: z.string().trim().regex(/^[A-Za-z0-9_./:+-]+$/).max(255).optional()
}).refine((body) => Boolean(body.sshAlias || body.sshHost), "SSH alias 或主机地址至少填写一个");
const SshConnectionBody = z.object({
  sshAlias: z.string().trim().regex(/^[A-Za-z0-9_.@:-]+$/).max(255).optional(),
  sshHost: z.string().trim().regex(/^[A-Za-z0-9_.:\[\]-]+$/).max(255).optional(),
  sshPort: z.number().int().min(1).max(65535).optional(),
  sshUser: z.string().trim().regex(/^[A-Za-z0-9_.@-]+$/).max(255).optional(),
  sshAuthMethod: z.enum(["config", "password", "private_key"]).optional(),
  sshPassword: z.string().max(4096).optional(),
  sshPrivateKey: z.string().max(20000).optional(),
  remoteCodexCliPath: z.string().trim().regex(/^[A-Za-z0-9_./:+-]+$/).max(255).optional()
}).refine((body) => Boolean(body.sshAlias || body.sshHost), "SSH alias 或主机地址至少填写一个");
const SessionParams = HostParams.extend({ id: z.string().min(1) });
const SessionDetailQuery = z.object({
  turns: z.union([z.literal("true"), z.literal("false"), z.boolean()]).optional(),
  turnLimit: z.coerce.number().int().positive().max(100).optional(),
  turnCursor: z.string().min(1).max(8192).optional(),
  historyVersion: z.string().max(200).optional()
});
const ListQuery = z.object({
  search: z.string().max(500).optional(),
  paginated: z.enum(["true", "false"]).optional(),
  compact: z.enum(["true", "false"]).optional(),
  cursor: z.string().min(1).max(8192).optional(),
  limit: z.coerce.number().int().positive().max(200).optional(),
  archive: z.enum(["all", "active", "archived"]).optional()
});
const CreateSessionBody = z.object({ cwd: z.string().trim().min(1).max(4096) });
const InputBody = z.object({
  text: z.string().trim().min(1).max(20000),
  permissionMode: z.enum(["default", "full_access"]).optional(),
  clientRequestId: z.string().min(1).max(128).optional(),
  useDesktopSettings: z.boolean().optional(),
  attachmentPaths: z.array(z.string().trim().min(1).max(4096)).max(10).optional()
});
const ResumeBody = z.object({
  permissionMode: z.enum(["default", "full_access"]).optional(),
  model: z.string().trim().min(1).max(200).nullable().optional(),
  reasoningEffort: z.string().trim().min(1).max(40).nullable().optional()
});
const MetadataBody = z.object({ remarkTitle: z.string().max(120).nullable() });
const ModelBody = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("follow_session"), model: z.null().optional(), modelProvider: z.null().optional(), reasoningEffort: z.null().optional() }),
  z.object({ mode: z.literal("override"), model: z.string().trim().min(1).max(200), modelProvider: z.string().trim().min(1).max(160).nullable().optional(), reasoningEffort: z.string().trim().min(1).max(40).nullable().optional() })
]);
const AttachmentBody = z.object({
  cwd: z.string().trim().min(1).max(4096), name: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().max(200).default("application/octet-stream"),
  size: z.number().int().nonnegative().max(20 * 1024 * 1024), data: z.string().min(1).max(28 * 1024 * 1024)
});
const FileQuery = z.object({ path: z.string().trim().min(1).max(8192) });
const BranchBody = z.object({ mode: z.enum(["compact_new_topic", "full_fork"] satisfies [SessionBranchMode, SessionBranchMode]) });
const HistoryContinuationBody = z.object({
  cwd: z.string().trim().min(1).max(4096), sourceTitle: z.string().trim().max(120),
  text: z.string().trim().min(1).max(20000), permissionMode: z.enum(["default", "full_access"]).optional()
});
const ApprovalParams = SessionParams.extend({ approvalId: z.string().min(1) });
const CreateTaskBody = z.object({ name: z.string().trim().min(1).max(120) });
const UpdateTaskBody = z.object({ name: z.string().trim().min(1).max(120).optional(), pinned: z.boolean().optional() }).refine((body) => body.name !== undefined || body.pinned !== undefined);
const TaskSessionBody = z.object({ cwd: z.string().trim().min(1).max(4096) });
const ApprovalBody = z.object({
  decision: z.enum(["accept", "acceptForSession", "decline", "cancel"]),
  answers: z.record(z.string(), z.array(z.string().max(4000))).optional()
});

export function registerHostRoutes(app: FastifyInstance, registry: HostRuntimeRegistry, collaborationStore?: CollaborationStore) {
  app.post("/api/hosts", async (request, reply) => {
    const user = await resolveRouteUser(request, collaborationStore);
    if (!user) return sendError(reply, 401, "UNAUTHENTICATED", "请先登录");
    if (user.role !== "owner") return sendError(reply, 403, "OWNER_REQUIRED", "只有主用户可以新增执行主机");
    const body = CreateHostBody.safeParse(request.body ?? {});
    if (!body.success) return sendError(reply, 400, "INVALID_HOST_BODY", "主机信息不完整或格式不正确");
    try {
      const host = await registry.addHost(body.data satisfies CreateHostInput);
      return reply.status(201).send({ host });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/已经配置/.test(message)) return sendError(reply, 409, "HOST_ALREADY_CONFIGURED", message);
      return sendError(reply, 400, "HOST_CREATE_FAILED", message);
    }
  });

  app.get("/api/hosts/ssh-config", async (request, reply) => {
    const user = await resolveRouteUser(request, collaborationStore);
    if (!user) return sendError(reply, 401, "UNAUTHENTICATED", "请先登录");
    if (user.role !== "owner") return sendError(reply, 403, "OWNER_REQUIRED", "只有主用户可以读取 SSH 配置");
    try { return reply.send(await registry.listSshConfig()); }
    catch (error) { return sendError(reply, 500, "SSH_CONFIG_READ_FAILED", sanitizeModelError(error)); }
  });

  app.post("/api/hosts/test-ssh", async (request, reply) => {
    const user = await resolveRouteUser(request, collaborationStore);
    if (!user) return sendError(reply, 401, "UNAUTHENTICATED", "请先登录");
    if (user.role !== "owner") return sendError(reply, 403, "OWNER_REQUIRED", "只有主用户可以测试 SSH 连接");
    const body = SshConnectionBody.safeParse(request.body ?? {});
    if (!body.success) return sendError(reply, 400, "INVALID_SSH_TEST_BODY", "SSH 测试参数不正确");
    try { return reply.send(await registry.testConnection(body.data)); }
    catch (error) { return sendError(reply, 400, "SSH_TEST_FAILED", sanitizeModelError(error)); }
  });

  app.get("/api/hosts", async (request, reply) => {
    const user = await resolveRouteUser(request, collaborationStore);
    if (!user) return sendError(reply, 401, "UNAUTHENTICATED", "请先登录");
    return reply.send({ hosts: registry.snapshots(), defaultHostId: registry.getDefault().host.id });
  });

  app.post("/api/hosts/:hostId/test", async (request, reply) => {
    const user = await resolveRouteUser(request, collaborationStore);
    if (!user) return sendError(reply, 401, "UNAUTHENTICATED", "请先登录");
    if (user.role !== "owner") return sendError(reply, 403, "OWNER_REQUIRED", "只有主用户可以测试主机连接");
    const context = getContext(registry, request, reply);
    if (!context) return;
    try { return reply.send(await registry.testHost(context.host.id)); }
    catch (error) { return sendError(reply, 400, "HOST_TEST_FAILED", sanitizeModelError(error)); }
  });

  app.get("/api/hosts/:hostId/health", async (request, reply) => {
    const user = await resolveRouteUser(request, collaborationStore);
    if (!user) return sendError(reply, 401, "UNAUTHENTICATED", "请先登录");
    const context = getContext(registry, request, reply);
    if (!context) return;
    const probe = await context.runtime.checkConnection();
    const snapshot = context.runtime.getSnapshot();
    return reply.send({
      ok: Boolean(snapshot.codexCliVersion) && probe.ok && snapshot.appServer.status === "ready" && snapshot.appServer.initialized,
      checkedAt: new Date().toISOString(),
      latencyMs: probe.latencyMs,
      error: probe.error,
      codexCli: { available: Boolean(snapshot.codexCliVersion), version: snapshot.codexCliVersion, error: snapshot.codexVersionError },
      appServer: snapshot.appServer,
      connection: snapshot.connection
    });
  });

  app.get("/api/hosts/:hostId/sessions", async (request, reply) => {
    const user = await resolveRouteUser(request, collaborationStore);
    if (!user) return sendError(reply, 401, "UNAUTHENTICATED", "请先登录");
    const query = ListQuery.safeParse(request.query ?? {});
    if (!query.success) return sendError(reply, 400, "INVALID_SESSION_QUERY", "会话查询参数不正确");
    const context = getContext(registry, request, reply);
    if (!context) return;
    try {
      const page = query.data.paginated === "true" && !query.data.search?.trim() && user.role === "owner"
        ? await context.sessionService.listSessionPage({ limit: query.data.limit, cursor: query.data.cursor, ...(query.data.archive ? { archive: query.data.archive } : {}) })
        : { sessions: await context.sessionService.listSessions(query.data), nextCursor: null };
      const visible = collaborationStore ? await collaborationStore.filterSessions(user.id, page.sessions) : page.sessions;
      const sessions = query.data.compact === "true" || query.data.paginated === "true"
        ? visible.map((session) => ({ ...session, summary: stripAmbientBrowserContext(session.summary).replace(/\s+/g, " ").slice(0, 240) }))
        : visible;
      return reply.send({ sessions: sessions.map((session) => withHost(session, context.host.id)), ...(query.data.paginated === "true" ? { nextCursor: page.nextCursor } : {}) });
    } catch (error) {
      return sendError(reply, 503, "CODEX_APP_SERVER_UNAVAILABLE", sanitizeModelError(error));
    }
  });

  app.post("/api/hosts/:hostId/sessions", async (request, reply) => {
    const user = await resolveRouteUser(request, collaborationStore);
    if (!user) return sendError(reply, 401, "UNAUTHENTICATED", "请先登录");
    if (user.role === "child") return sendError(reply, 403, "OWNER_REQUIRED", "子用户不能创建新会话");
    const params = HostParams.safeParse(request.params);
    const body = CreateSessionBody.safeParse(request.body);
    if (!params.success || !body.success) return sendError(reply, 400, "INVALID_SESSION_CREATE", "新会话参数不正确");
    const context = registry.get(params.data.hostId);
    if (!context) return sendError(reply, 404, "HOST_NOT_FOUND", "主机不存在");
    try {
      const result = await context.runtime.runtimeManager.startThread(body.data.cwd);
      return reply.status(201).send({ threadId: result.threadId, runtime: result.runtime, session: withHost(makeCreatedSession(result.threadId, body.data.cwd, result.runtime), context.host.id) });
    } catch (error) { return sendError(reply, 503, "SESSION_CREATE_FAILED", sanitizeModelError(error)); }
  });

  app.get("/api/hosts/:hostId/sessions/:id", async (request, reply) => {
    const access = await requireSessionAccess(request, reply, registry, collaborationStore);
    if (!access) return;
    const { context, params, user } = access;
    const query = SessionDetailQuery.safeParse(request.query ?? {});
    if (!query.success) return sendError(reply, 400, "INVALID_SESSION_QUERY", "会话详情查询参数不正确");
    try {
      const session = await context.sessionService.getSessionDetail(params.id, {
        includeTurns: query.data.turns !== false && query.data.turns !== "false",
        turnLimit: query.data.turnLimit, turnCursor: query.data.turnCursor, historyVersion: query.data.historyVersion
      });
      return reply.send({ session: withHost(session, context.host.id) });
    } catch (error) {
      if (error instanceof Error && error.message === "Session not found") return sendError(reply, 404, "SESSION_NOT_FOUND", "会话不存在");
      return sendError(reply, 503, "CODEX_APP_SERVER_UNAVAILABLE", sanitizeModelError(error));
    }
  });

  app.get("/api/hosts/:hostId/sessions/:id/runtime", async (request, reply) => {
    const access = await requireSessionAccess(request, reply, registry, collaborationStore);
    if (!access) return;
    const { context, params, user } = access;
    try {
      const permissionMode = user.role === "child" ? "default" : await context.sessionService.getPermissionMode(params.id);
      const runtime = context.runtime.runtimeManager.hydratePermissionMode(params.id, permissionMode);
      const refreshed = await context.runtime.runtimeManager.refreshExternal(params.id).catch(() => runtime);
      return reply.send({ runtime: refreshed, approvals: context.runtime.runtimeManager.approvalService.listPending(params.id) });
    } catch (error) { return sendError(reply, 503, "RUNTIME_UNAVAILABLE", sanitizeModelError(error)); }
  });

  app.post("/api/hosts/:hostId/sessions/:id/input", async (request, reply) => {
    const body = InputBody.safeParse(request.body);
    if (!body.success) return sendError(reply, 400, "INVALID_SESSION_INPUT", "输入内容不正确");
    const access = await requireSessionAccess(request, reply, registry, collaborationStore);
    if (!access) return;
    const { context, params, user } = access;
    if (user.role === "child" && body.data.permissionMode === "full_access") return sendError(reply, 403, "FULL_ACCESS_FORBIDDEN", "子用户只能使用默认受控模式");
    try {
      await ensureChildControlledRuntime(user, params.id, context);
      const current = context.runtime.runtimeManager.getRuntime(params.id);
      const isRemoteHost = context.host.transport === "ssh";
      const useDesktopSettings = !isRemoteHost && user.role === "owner" && body.data.useDesktopSettings === true;
      if (useDesktopSettings && body.data.permissionMode !== undefined) {
        return sendError(reply, 400, "INVALID_SESSION_INPUT", "跟随桌面设置时不能同时指定权限覆盖");
      }
      // A stale client may still send this flag after switching to an SSH
      // session. Remote queues always use the remote Codex process settings;
      // ignore the flag instead of turning a text hand-off into a hard error.
      const { useDesktopSettings: _ignoredDesktopSettings, ...remoteInput } = body.data;
      const input = isRemoteHost ? remoteInput : body.data;
      const permissionMode = user.role === "child" ? "default" : isLiveRuntime(current) ? current.permissionMode : body.data.permissionMode ?? await context.sessionService.getPermissionMode(params.id);
      if (user.role !== "child" && body.data.permissionMode && body.data.permissionMode !== "default") await context.sessionService.updatePermissionMode(params.id, body.data.permissionMode);
      // An external queue is only a text hand-off. Do not attach Manage's
      // model override to it; the Codex client remains the owner of model/
      // settings for that turn.
      const modelOverride = useDesktopSettings || current?.executionSource === "external_queue"
        ? undefined
        : await context.sessionModelService.resolveForTurn(params.id).catch(() => undefined);
      const runtime = await context.runtime.runtimeManager.sendInput(params.id, {
        ...input,
        permissionMode: useDesktopSettings ? undefined : permissionMode,
        modelOverride,
        clientRequestId: input.clientRequestId ?? randomUUID(),
        allowExternalQueue: user.role !== "child"
      });
      return reply.status(runtime.executionSource === "external_queue" ? 202 : 200).send({ runtime });
    } catch (error) {
      return sendOperationError(reply, error, "SESSION_INPUT_FAILED");
    }
  });

  app.post("/api/hosts/:hostId/sessions/:id/resume", async (request, reply) => {
    const body = ResumeBody.safeParse(request.body ?? {});
    if (!body.success) return sendError(reply, 400, "INVALID_PERMISSION_MODE", "会话权限模式不正确");
    const access = await requireSessionAccess(request, reply, registry, collaborationStore);
    if (!access) return;
    const { context, params, user } = access;
    if (user.role === "child" && body.data.permissionMode === "full_access") return sendError(reply, 403, "FULL_ACCESS_FORBIDDEN", "子用户只能使用默认受控模式");
    try {
      await ensureChildControlledRuntime(user, params.id, context);
      const permissionMode = user.role === "child" ? "default" : body.data.permissionMode ?? await context.sessionService.getPermissionMode(params.id);
      if (user.role !== "child" && body.data.permissionMode) await context.sessionService.updatePermissionMode(params.id, permissionMode);
      const modelOverride = body.data.model ? await context.sessionModelService.resolveForResume(params.id, { model: body.data.model, reasoningEffort: body.data.reasoningEffort }) : undefined;
      const runtime = await context.runtime.runtimeManager.resumeThread(params.id, { permissionMode, modelOverride });
      return reply.send({ runtime });
    } catch (error) { return sendOperationError(reply, error, "SESSION_RESUME_FAILED"); }
  });

  app.patch("/api/hosts/:hostId/sessions/:id/metadata", async (request, reply) => {
    const body = MetadataBody.safeParse(request.body);
    if (!body.success) return sendError(reply, 400, "INVALID_SESSION_METADATA", "会话备注标题不正确");
    const access = await requireSessionAccess(request, reply, registry, collaborationStore);
    if (!access) return;
    if (access.user.role === "child") return sendError(reply, 403, "OWNER_REQUIRED", "子用户不能修改会话元数据");
    try { return reply.send({ session: withHost(await access.context.sessionService.updateMetadata(access.params.id, body.data.remarkTitle?.trim() || null), access.context.host.id) }); }
    catch (error) { return sendError(reply, 503, "CODEX_APP_SERVER_UNAVAILABLE", sanitizeModelError(error)); }
  });

  app.patch("/api/hosts/:hostId/sessions/:id/model", async (request, reply) => {
    const body = ModelBody.safeParse(request.body);
    if (!body.success) return sendError(reply, 400, "INVALID_MODEL_SELECTION", "模型选择参数不正确");
    const access = await requireSessionAccess(request, reply, registry, collaborationStore);
    if (!access) return;
    try {
      if (access.context.runtime.runtimeManager.getRuntime(access.params.id).executionSource === "external_queue" && body.data.mode !== "follow_session") throw new ModelDomainError("DESKTOP_QUEUE_TEXT_ONLY", "此会话的模型和权限请到桌面调整", 409);
      await ensureChildControlledRuntime(access.user, access.params.id, access.context);
      const result = await access.context.sessionModelService.updateSelection(access.params.id, body.data);
      return reply.status(result.confirmationPending ? 202 : 200).send(result);
    } catch (error) { return sendOperationError(reply, error, "MODEL_SWITCH_FAILED"); }
  });

  app.post("/api/hosts/:hostId/sessions/:id/attachments", async (request, reply) => {
    const body = AttachmentBody.safeParse(request.body);
    if (!body.success) return sendError(reply, 400, "INVALID_ATTACHMENT", "附件格式或大小不正确");
    const access = await requireSessionAccess(request, reply, registry, collaborationStore);
    if (!access) return;
    if (access.context.host.transport !== "local") return sendError(reply, 501, "REMOTE_ATTACHMENT_UPLOAD_UNSUPPORTED", "远程主机附件上传暂不支持，请先将文件放到远程工作目录，再通过 attachmentPaths 引用");
    try {
      let workspace = body.data.cwd;
      try { workspace = (await access.context.sessionService.getSessionDetail(access.params.id, { includeTurns: false })).workspace; } catch (error) { if (!(error instanceof Error) || error.message !== "Session not found") throw error; }
      const decoded = Buffer.from(body.data.data, "base64");
      if (decoded.length !== body.data.size || decoded.length > 20 * 1024 * 1024) return sendError(reply, 413, "ATTACHMENT_TOO_LARGE", "附件大小不正确");
      const safeName = basename(body.data.name).replace(/[^a-zA-Z0-9._-]/g, "_") || "attachment";
      const directory = resolve(workspace, ".codex-manage", "attachments", access.params.id);
      await mkdir(directory, { recursive: true });
      const path = join(directory, `${randomUUID()}-${safeName}`);
      await writeFile(path, decoded, { flag: "wx" });
      return reply.status(201).send({ attachment: { name: body.data.name, mimeType: body.data.mimeType, size: decoded.length, path } });
    } catch (error) { return sendError(reply, 503, "ATTACHMENT_UPLOAD_FAILED", sanitizeModelError(error)); }
  });

  app.get("/api/hosts/:hostId/sessions/:id/files", async (request, reply) => {
    const access = await requireSessionAccess(request, reply, registry, collaborationStore);
    if (!access) return;
    if (access.context.host.transport !== "local") return sendError(reply, 501, "REMOTE_FILE_DOWNLOAD_UNSUPPORTED", "远程主机文件下载暂不支持，请使用 SSH 或将文件复制到管理端");
    const query = FileQuery.safeParse(request.query ?? {});
    if (!query.success) return sendError(reply, 400, "INVALID_FILE_QUERY", "文件路径不正确");
    try {
      const session = await access.context.sessionService.getSessionDetail(access.params.id, { includeTurns: false });
      const workspace = await realpath(session.workspace);
      const filePath = await realpath(resolve(query.data.path));
      const fileRelative = relative(workspace, filePath);
      if (!fileRelative || fileRelative === ".." || fileRelative.startsWith(`..${sep}`) || fileRelative.startsWith(sep)) return sendError(reply, 403, "FILE_OUTSIDE_WORKSPACE", "文件不在当前会话工作目录内");
      const info = await stat(filePath);
      if (!info.isFile()) return sendError(reply, 404, "FILE_NOT_FOUND", "文件不存在");
      const fileName = basename(filePath);
      reply.header("content-type", mimeTypeFor(fileName));
      reply.header("content-length", String(info.size));
      reply.header("content-disposition", `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`);
      return reply.send(createReadStream(filePath));
    } catch (error) {
      if (error instanceof Error && ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return sendError(reply, 404, "FILE_NOT_FOUND", "文件不存在");
      return sendError(reply, 503, "FILE_DOWNLOAD_FAILED", sanitizeModelError(error));
    }
  });

  app.post("/api/hosts/:hostId/sessions/:id/branch", async (request, reply) => {
    const body = BranchBody.safeParse(request.body);
    if (!body.success) return sendError(reply, 400, "INVALID_SESSION_BRANCH", "分支模式不正确");
    const access = await requireSessionAccess(request, reply, registry, collaborationStore);
    if (!access) return;
    try {
      await ensureChildControlledRuntime(access.user, access.params.id, access.context);
      const source = await access.context.sessionService.getSessionDetail(access.params.id, { includeTurns: false });
      const result = await access.context.runtime.runtimeManager.branchThread(access.params.id, body.data.mode);
      const title = makeBranchTitle(source.title, body.data.mode);
      await access.context.sessionService.updateMetadata(result.threadId, title);
      await access.context.sessionService.updatePermissionMode(result.threadId, result.runtime.permissionMode).catch(() => undefined);
      const session = await access.context.sessionService.getSessionDetail(result.threadId, { includeTurns: true });
      return reply.status(201).send({ session: withHost(session, access.context.host.id), runtime: result.runtime, mode: body.data.mode });
    } catch (error) { return sendOperationError(reply, error, "SESSION_BRANCH_FAILED"); }
  });

  app.post("/api/hosts/:hostId/sessions/:id/continue-from-history", async (request, reply) => {
    const body = HistoryContinuationBody.safeParse(request.body);
    if (!body.success) return sendError(reply, 400, "INVALID_HISTORY_CONTINUATION", "历史续聊参数不正确");
    const access = await requireSessionAccess(request, reply, registry, collaborationStore);
    if (!access) return;
    if (access.user.role === "child") return sendError(reply, 403, "OWNER_REQUIRED", "子用户不能创建历史续聊会话");
    try {
      const permissionMode = body.data.permissionMode ?? await access.context.sessionService.getPermissionMode(access.params.id);
      const modelOverride = await access.context.sessionModelService.resolveForTurn(access.params.id).catch(() => undefined);
      const result = await access.context.runtime.runtimeManager.startHistoryContinuation(body.data.cwd, access.params.id, body.data.text, { permissionMode, modelOverride });
      const title = makeHistoryContinuationTitle(body.data.sourceTitle);
      let metadataError: string | null = null;
      try { await access.context.sessionService.setRemarkTitle(result.threadId, title); await access.context.sessionService.updatePermissionMode(result.threadId, result.runtime.permissionMode); }
      catch (error) { metadataError = sanitizeModelError(error); }
      return reply.status(201).send({ session: withHost(makeHistoryContinuationSession(result.threadId, title, body.data.cwd, result.runtime), access.context.host.id), runtime: result.runtime, sourceSessionId: access.params.id, inputError: result.inputError, metadataError });
    } catch (error) { return sendError(reply, 409, "SESSION_HISTORY_CONTINUATION_FAILED", sanitizeModelError(error)); }
  });

  app.post("/api/hosts/:hostId/sessions/:id/approvals/:approvalId", async (request, reply) => {
    const params = ApprovalParams.safeParse(request.params);
    const body = ApprovalBody.safeParse(request.body);
    if (!params.success || !body.success) return sendError(reply, 400, "INVALID_APPROVAL_BODY", "审批内容不正确");
    const access = await requireSessionAccess(request, reply, registry, collaborationStore);
    if (!access) return;
    try { await ensureChildControlledRuntime(access.user, params.data.id, access.context); return reply.send(access.context.runtime.runtimeManager.submitApproval(params.data.id, params.data.approvalId, body.data)); }
    catch (error) { return sendOperationError(reply, error, "APPROVAL_FAILED"); }
  });

  app.get("/api/hosts/:hostId/sessions/:id/commands", async (request, reply) => {
    const access = await requireSessionAccess(request, reply, registry, collaborationStore);
    if (!access) return;
    if (!access.context.jsonlSessionParser) return sendError(reply, 501, "REMOTE_COMMANDS_UNSUPPORTED", "远程主机历史命令暂不支持本地 JSONL 读取");
    try { return reply.send(await access.context.jsonlSessionParser.listCommands(access.params.id)); }
    catch (error) { return sendError(reply, 500, "SESSION_COMMANDS_UNAVAILABLE", sanitizeModelError(error)); }
  });

  app.get("/api/hosts/:hostId/sessions/:id/desktop-questions", async (request, reply) => {
    const access = await requireSessionAccess(request, reply, registry, collaborationStore);
    if (!access) return;
    return reply.send({ available: false, turnId: null, questions: [], submissions: [] });
  });

  app.get("/api/hosts/:hostId/sessions/:id/ws", { websocket: true }, async (socket, request) => {
    const params = SessionParams.safeParse(request.params);
    const context = params.success ? registry.get(params.data.hostId) : null;
    const user = await resolveRouteUser(request, collaborationStore);
    if (!params.success || !context || !user || (collaborationStore && user.role === "child" && !(await collaborationStore.canAccessSession(user.id, params.data.id)))) { socket.close(1008, "forbidden"); return; }
    const query = request.query && typeof request.query === "object" ? request.query as Record<string, unknown> : {};
    const afterSeq = Number(query.afterSeq ?? 0);
    const send = (message: unknown) => { if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message)); };
    const unsubscribe = context.runtime.runtimeManager.eventHub.subscribe(params.data.id, send);
    send({ seq: context.runtime.runtimeManager.eventHub.getLastSeq(params.data.id), threadId: params.data.id, type: "snapshot", payload: { runtime: context.runtime.runtimeManager.getRuntime(params.data.id), approvals: context.runtime.runtimeManager.approvalService.listPending(params.data.id), events: context.runtime.runtimeManager.eventHub.getEvents(params.data.id, Number.isFinite(afterSeq) ? afterSeq : 0) }, createdAt: new Date().toISOString() });
    socket.on("close", unsubscribe); socket.on("error", unsubscribe);
  });

  app.get("/api/hosts/:hostId/tasks", async (request, reply) => {
    const user = await resolveRouteUser(request, collaborationStore);
    if (!user) return sendError(reply, 401, "UNAUTHENTICATED", "请先登录");
    const context = getContext(registry, request, reply);
    if (!context) return;
    try {
      const sessions = await context.sessionService.getSessionSummaries(await context.taskStore.sessionIds());
      const visible = collaborationStore ? await collaborationStore.filterSessions(user.id, sessions) : sessions;
      return reply.send({ tasks: await context.taskStore.list(visible) });
    } catch (error) { return sendError(reply, 503, "TASK_LIST_FAILED", sanitizeModelError(error)); }
  });

  app.post("/api/hosts/:hostId/tasks", async (request, reply) => {
    const user = await resolveRouteUser(request, collaborationStore);
    if (!user) return sendError(reply, 401, "UNAUTHENTICATED", "请先登录");
    if (user.role === "child") return sendError(reply, 403, "OWNER_REQUIRED", "子用户不能创建任务");
    const body = CreateTaskBody.safeParse(request.body);
    const context = getContext(registry, request, reply);
    if (!body.success) return sendError(reply, 400, "INVALID_TASK", "任务名称不正确");
    if (!context) return;
    try { const task = await context.taskStore.create(body.data.name); return reply.status(201).send({ task: (await context.taskStore.get(task.id, []))! }); }
    catch (error) { return sendError(reply, 400, "TASK_CREATE_FAILED", sanitizeModelError(error)); }
  });

  app.get("/api/hosts/:hostId/tasks/:id", async (request, reply) => {
    const user = await resolveRouteUser(request, collaborationStore);
    if (!user) return sendError(reply, 401, "UNAUTHENTICATED", "请先登录");
    const params = z.object({ hostId: z.string().min(1), id: z.string().min(1) }).safeParse(request.params);
    if (!params.success) return sendError(reply, 400, "INVALID_TASK_PARAMS", "任务参数不正确");
    const context = registry.get(params.data.hostId);
    if (!context) return sendError(reply, 404, "HOST_NOT_FOUND", "主机不存在");
    try {
      const stored = await context.taskStore.get(params.data.id, []);
      if (!stored) return sendError(reply, 404, "TASK_NOT_FOUND", "任务不存在");
      const sessions = await context.sessionService.getSessionSummaries(stored.sessionIds);
      const visible = collaborationStore ? await collaborationStore.filterSessions(user.id, sessions) : sessions;
      const task = await context.taskStore.get(params.data.id, visible);
      if (!task) return sendError(reply, 404, "TASK_NOT_FOUND", "任务不存在");
      return reply.send({ task });
    } catch (error) { return sendError(reply, 503, "TASK_DETAIL_FAILED", sanitizeModelError(error)); }
  });

  app.patch("/api/hosts/:hostId/tasks/:id", async (request, reply) => {
    const user = await resolveRouteUser(request, collaborationStore);
    if (!user) return sendError(reply, 401, "UNAUTHENTICATED", "请先登录");
    if (user.role === "child") return sendError(reply, 403, "OWNER_REQUIRED", "子用户不能编辑任务");
    const params = z.object({ hostId: z.string().min(1), id: z.string().min(1) }).safeParse(request.params);
    const body = UpdateTaskBody.safeParse(request.body);
    if (!params.success || !body.success) return sendError(reply, 400, "INVALID_TASK", "任务参数不正确");
    const context = registry.get(params.data.hostId);
    if (!context) return sendError(reply, 404, "HOST_NOT_FOUND", "主机不存在");
    try {
      const task = await context.taskStore.update(params.data.id, body.data);
      const sessions = await context.sessionService.getSessionSummaries(task.sessionIds);
      return reply.send({ task: (await context.taskStore.get(task.id, sessions))! });
    } catch (error) { return sendError(reply, 400, "TASK_UPDATE_FAILED", sanitizeModelError(error)); }
  });

  app.post("/api/hosts/:hostId/tasks/:id/sessions/:sessionId", async (request, reply) => {
    const user = await resolveRouteUser(request, collaborationStore);
    if (!user) return sendError(reply, 401, "UNAUTHENTICATED", "请先登录");
    if (user.role === "child") return sendError(reply, 403, "OWNER_REQUIRED", "子用户不能归属会话");
    const params = z.object({ hostId: z.string().min(1), id: z.string().min(1), sessionId: z.string().min(1) }).safeParse(request.params);
    if (!params.success) return sendError(reply, 400, "INVALID_TASK_SESSION", "任务会话参数不正确");
    const context = registry.get(params.data.hostId);
    if (!context) return sendError(reply, 404, "HOST_NOT_FOUND", "主机不存在");
    try {
      const sessions = await context.sessionService.getSessionSummaries([params.data.sessionId]);
      if (sessions.length === 0) return sendError(reply, 404, "SESSION_NOT_FOUND", "会话不存在");
      const task = await context.taskStore.addSession(params.data.id, params.data.sessionId);
      return reply.send({ task: (await context.taskStore.get(task.id, sessions))! });
    } catch (error) { return sendError(reply, 400, "TASK_SESSION_ATTACH_FAILED", sanitizeModelError(error)); }
  });

  app.post("/api/hosts/:hostId/tasks/:id/sessions", async (request, reply) => {
    const user = await resolveRouteUser(request, collaborationStore);
    if (!user) return sendError(reply, 401, "UNAUTHENTICATED", "请先登录");
    if (user.role === "child") return sendError(reply, 403, "OWNER_REQUIRED", "子用户不能创建新会话");
    const params = z.object({ hostId: z.string().min(1), id: z.string().min(1) }).safeParse(request.params);
    const body = TaskSessionBody.safeParse(request.body);
    if (!params.success || !body.success) return sendError(reply, 400, "INVALID_TASK_SESSION", "任务会话参数不正确");
    const context = registry.get(params.data.hostId);
    if (!context) return sendError(reply, 404, "HOST_NOT_FOUND", "主机不存在");
    try {
      const stored = await context.taskStore.get(params.data.id, []);
      if (!stored) return sendError(reply, 404, "TASK_NOT_FOUND", "任务不存在");
      const sessions = await context.sessionService.getSessionSummaries(stored.sessionIds);
      const task = await context.taskStore.get(params.data.id, sessions);
      if (!task) return sendError(reply, 404, "TASK_NOT_FOUND", "任务不存在");
      const contextPrompt = buildTaskContextPrompt(task.name, task.sessions);
      if (context.host.transport === "local") await mkdir(body.data.cwd, { recursive: true });
      const result = await context.runtime.runtimeManager.startThread(body.data.cwd);
      const runtime = await context.runtime.runtimeManager.sendInput(result.threadId, { text: contextPrompt, permissionMode: "default", allowExternalQueue: true });
      await context.taskStore.recordRun(task.id, result.threadId, runtime.status === "running" ? "running" : "starting");
      const nextSessions = [...sessions, makeCreatedSession(result.threadId, body.data.cwd, runtime)];
      return reply.status(201).send({ threadId: result.threadId, runtime, session: withHost(makeCreatedSession(result.threadId, body.data.cwd, runtime), context.host.id), task: await context.taskStore.get(task.id, nextSessions), contextPrompt });
    } catch (error) { return sendError(reply, 503, "TASK_SESSION_CREATE_FAILED", sanitizeModelError(error)); }
  });

  app.post("/api/hosts/:hostId/tasks/:id/recover", async (request, reply) => {
    const user = await resolveRouteUser(request, collaborationStore);
    if (!user) return sendError(reply, 401, "UNAUTHENTICATED", "请先登录");
    if (user.role === "child") return sendError(reply, 403, "OWNER_REQUIRED", "只有主用户可以恢复后台任务");
    const params = z.object({ hostId: z.string().min(1), id: z.string().min(1) }).safeParse(request.params);
    if (!params.success) return sendError(reply, 400, "INVALID_TASK_PARAMS", "任务参数不正确");
    const context = registry.get(params.data.hostId);
    if (!context) return sendError(reply, 404, "HOST_NOT_FOUND", "主机不存在");
    try {
      const stored = await context.taskStore.get(params.data.id, []);
      if (!stored || stored.sessionIds.length === 0) return sendError(reply, 404, "TASK_SESSION_NOT_FOUND", "任务没有可恢复的会话");
      const sessions = await context.sessionService.getSessionSummaries(stored.sessionIds);
      const latest = [...sessions].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0];
      if (!latest) return sendError(reply, 404, "TASK_SESSION_NOT_FOUND", "任务没有可恢复的会话");
      const runtime = await context.runtime.runtimeManager.resumeThread(latest.id, { permissionMode: "default" });
      await context.taskStore.recordRun(params.data.id, latest.id, "running");
      return reply.send({ runtime, task: await context.taskStore.get(params.data.id, sessions) });
    } catch (error) {
      await context.taskStore.recordRun(params.data.id, "", "failed", sanitizeModelError(error)).catch(() => undefined);
      return sendError(reply, 503, "TASK_RECOVER_FAILED", sanitizeModelError(error));
    }
  });

  app.get("/api/hosts/:hostId/models", async (request, reply) => {
    const user = await resolveRouteUser(request, collaborationStore);
    if (!user) return sendError(reply, 401, "UNAUTHENTICATED", "请先登录");
    const context = getContext(registry, request, reply);
    if (!context) return;
    try { return reply.send(await context.modelCatalog.list()); }
    catch (error) { return sendError(reply, 503, "MODEL_CATALOG_UNAVAILABLE", sanitizeModelError(error)); }
  });

  app.post("/api/hosts/:hostId/runtime/reconnect", async (request, reply) => {
    const user = await resolveRouteUser(request, collaborationStore);
    if (!user) return sendError(reply, 401, "UNAUTHENTICATED", "请先登录");
    if (user.role !== "owner") return sendError(reply, 403, "OWNER_REQUIRED", "只有主用户可以重连运行时");
    const context = getContext(registry, request, reply);
    if (!context) return;
    try {
      await context.runtime.ensureReady(15_000);
      context.modelCatalog.invalidate();
      return reply.send({ runtime: context.runtime.getSnapshot() });
    } catch (error) {
      return sendError(reply, 503, "RUNTIME_RECONNECT_FAILED", sanitizeModelError(error));
    }
  });

  app.post("/api/hosts/:hostId/runtime/reload", async (request, reply) => {
    const user = await resolveRouteUser(request, collaborationStore);
    if (!user) return sendError(reply, 401, "UNAUTHENTICATED", "请先登录");
    if (user.role !== "owner") return sendError(reply, 403, "OWNER_REQUIRED", "只有主用户可以刷新运行时");
    const context = getContext(registry, request, reply);
    if (!context) return;
    const body = z.object({ trigger: z.enum(["manual", "config_watcher"]).default("manual"), reason: z.string().trim().max(200).nullable().default(null) }).safeParse(request.body ?? {});
    if (!body.success) return sendError(reply, 400, "INVALID_RUNTIME_RELOAD_BODY", "运行时刷新请求格式不正确");
    try { const result = await context.runtime.reloadAppServer(body.data); context.modelCatalog.invalidate(); return reply.send({ runtime: result }); }
    catch (error) { return sendError(reply, error instanceof ModelDomainError ? error.statusCode : 503, error instanceof ModelDomainError ? error.code : "RUNTIME_RELOAD_FAILED", sanitizeModelError(error)); }
  });
}

async function requireSessionAccess(request: FastifyRequest, reply: FastifyReply, registry: HostRuntimeRegistry, collaborationStore?: CollaborationStore) {
  const params = SessionParams.safeParse(request.params);
  if (!params.success) { sendError(reply, 400, "INVALID_SESSION_PARAMS", "会话参数不正确"); return null; }
  const user = await resolveRouteUser(request, collaborationStore);
  if (!user) { sendError(reply, 401, "UNAUTHENTICATED", "请先登录"); return null; }
  if (collaborationStore && user.role === "child" && !(await collaborationStore.canAccessSession(user.id, params.data.id))) { sendError(reply, 403, "SESSION_ACCESS_DENIED", "你没有权限访问该会话"); return null; }
  const context = registry.get(params.data.hostId);
  if (!context) { sendError(reply, 404, "HOST_NOT_FOUND", "主机不存在"); return null; }
  return { params: params.data, user, context };
}

async function resolveRouteUser(request: FastifyRequest, collaborationStore?: CollaborationStore): Promise<UserIdentity | null> {
  if (!collaborationStore) return request.authUser ?? await resolveAuthUser(request);
  return await resolveAuthUser(request, collaborationStore);
}

function getContext(registry: HostRuntimeRegistry, request: FastifyRequest, reply: FastifyReply): HostRuntimeContext | null {
  const params = HostParams.safeParse(request.params);
  if (!params.success) { sendError(reply, 400, "INVALID_HOST_PARAMS", "主机参数不正确"); return null; }
  const context = registry.get(params.data.hostId);
  if (!context) { sendError(reply, 404, "HOST_NOT_FOUND", "主机不存在"); return null; }
  return context;
}

async function ensureChildControlledRuntime(user: UserIdentity, sessionId: string, context: HostRuntimeContext) {
  if (user.role !== "child") return;
  const runtime = context.runtime.runtimeManager.getRuntime(sessionId);
  if (runtime.permissionMode !== "full_access") return runtime;
  if (["history", "waiting_input", "exited", "failed"].includes(runtime.status)) return context.runtime.runtimeManager.resumeThread(sessionId, { permissionMode: "default" });
  throw new Error("CHILD_RUNTIME_REQUIRES_CONTROLLED_MODE");
}

function isLiveRuntime(runtime: ReturnType<HostRuntimeContext["runtime"]["runtimeManager"]["getRuntime"]>) {
  return ["starting", "running", "waiting_input", "waiting_approval", "waiting_user"].includes(runtime.status);
}

function sendOperationError(reply: FastifyReply, error: unknown, fallbackCode: string) {
  if (error instanceof ModelDomainError) return sendError(reply, error.statusCode, error.code, error.message, error.details);
  const message = error instanceof Error ? error.message : String(error);
  if (message === "CHILD_RUNTIME_REQUIRES_CONTROLLED_MODE") return sendError(reply, 409, message, "该会话当前未处于受控运行模式，请先由主用户切换为受控模式");
  if (/already has an active writer|active writer|writer lock/i.test(message)) return sendError(reply, 409, "SESSION_ACTIVE_WRITER", "此会话由其他客户端持有写入权，当前操作无法继续", { cause: sanitizeModelError(error) });
  return sendError(reply, 409, fallbackCode, sanitizeModelError(error));
}

function buildTaskContextPrompt(taskName: string, sessions: SessionSummary[]): string {
  const history = sessions.length === 0 ? "（暂无历史会话）" : sessions.map((session, index) => `${index + 1}. 名称：${session.title}\n   时间：${session.updatedAt}\n   访问标识：${session.id}\n   摘要：${session.summary}`).join("\n");
  return `你正在继续任务「${taskName}」。请先读取该任务下的所有历史会话，了解已有背景、讨论过程、结论和未完成事项，并将它们作为当前任务的共享上下文。\n\n任务历史会话：\n${history}\n\n请基于以上上下文继续处理本次任务。`;
}

function withHost<T extends SessionSummary>(session: T, hostId: string): T { return { ...session, hostId }; }
function makeCreatedSession(threadId: string, cwd: string, runtime: SessionSummary["status"] extends never ? never : ReturnType<HostRuntimeContext["runtime"]["runtimeManager"]["getRuntime"]>): SessionSummary {
  return { id: threadId, sessionId: threadId, title: "新会话", defaultTitle: "新会话", remarkTitle: null, summary: "新建会话，可以开始输入任务", workspace: cwd, createdAt: runtime.startedAt, updatedAt: runtime.updatedAt, status: runtime.status, cliVersion: null, source: "codex_manage_created" };
}
function makeBranchTitle(sourceTitle: string, mode: SessionBranchMode) { const suffix = mode === "compact_new_topic" ? " · 压缩后新话题" : " · Fork（保留全部历史）"; return `${Array.from(sourceTitle.trim() || "未命名会话").slice(0, Math.max(1, 120 - suffix.length)).join("")}${suffix}`; }
function makeHistoryContinuationTitle(sourceTitle: string) { const suffix = " · 历史续聊（新会话）"; return `${Array.from(sourceTitle.trim() || "未命名会话").slice(0, Math.max(1, 120 - suffix.length)).join("")}${suffix}`; }
function makeHistoryContinuationSession(threadId: string, title: string, cwd: string, runtime: ReturnType<HostRuntimeContext["runtime"]["runtimeManager"]["getRuntime"]>): SessionSummary { return { id: threadId, sessionId: threadId, title, defaultTitle: threadId, remarkTitle: title, summary: "从原会话历史继续处理", workspace: cwd, createdAt: runtime.startedAt, updatedAt: runtime.updatedAt, status: runtime.status, cliVersion: null, source: "codex_manage_history_continuation" }; }
function mimeTypeFor(fileName: string): string { switch (extname(fileName).toLowerCase()) { case ".png": return "image/png"; case ".jpg": case ".jpeg": return "image/jpeg"; case ".gif": return "image/gif"; case ".webp": return "image/webp"; case ".pdf": return "application/pdf"; case ".json": return "application/json; charset=utf-8"; case ".txt": case ".md": return "text/plain; charset=utf-8"; case ".zip": return "application/zip"; default: return "application/octet-stream"; } }

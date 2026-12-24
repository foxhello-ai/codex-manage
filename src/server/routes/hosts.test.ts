import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { registerHostRoutes } from "./hosts";
import { ownerIdentity } from "../auth/session";

function createRuntime(status: "history" | "waiting_input" = "history") {
  const runtime = {
    threadId: "thread-1", status, permissionMode: "default", activeTurnId: null,
    startedAt: "2026-12-21T00:00:00.000Z", updatedAt: "2026-12-21T00:00:00.000Z",
    lastError: null, model: null, modelProvider: null, reasoningEffort: null,
    modelSelection: { mode: "follow_session", preferredModel: null, preferredReasoningEffort: null, updatedAt: null, applied: false, confirmationPending: false, lastError: null, actualModel: null, actualModelProvider: null, actualReasoningEffort: null, actualModelSupported: null },
    modelChangeStatus: "idle", modelChangeError: null, executionSource: "manage"
  } as any;
  return runtime;
}

function makeApp(externalQueue = false, transport: "ssh" | "local" = "ssh") {
  const runtime = createRuntime();
  if (externalQueue) runtime.executionSource = "external_queue";
  const runtimeManager = {
    startThread: vi.fn(async () => ({ threadId: "thread-new", runtime })),
    getRuntime: vi.fn(() => runtime),
    hydratePermissionMode: vi.fn(() => runtime),
    refreshExternal: vi.fn(async () => runtime),
    sendInput: vi.fn(async () => ({ ...runtime, status: "waiting_input" })),
    resumeThread: vi.fn(async () => runtime),
    eventHub: { subscribe: vi.fn(() => () => undefined), getLastSeq: vi.fn(() => 0), getEvents: vi.fn(() => []) },
    approvalService: { listPending: vi.fn(() => []) },
    submitApproval: vi.fn(() => ({ approval: {}, runtime }))
  };
  const sessionService = {
    listSessions: vi.fn(async () => [{ id: "thread-1", sessionId: "thread-1", title: "Remote", defaultTitle: "Remote", remarkTitle: null, summary: "summary", workspace: "/remote/work", createdAt: "2026-12-21T00:00:00.000Z", updatedAt: "2026-12-21T00:00:00.000Z", status: "history", cliVersion: null, source: null }]),
    getSessionDetail: vi.fn(async () => ({ id: "thread-1", sessionId: "thread-1", title: "Remote", defaultTitle: "Remote", remarkTitle: null, summary: "summary", workspace: "/remote/work", createdAt: "2026-12-21T00:00:00.000Z", updatedAt: "2026-12-21T00:00:00.000Z", status: "history", cliVersion: null, source: null, path: null, modelProvider: null, historyMode: null, modelState: {}, turns: [] })),
    getPermissionMode: vi.fn(async () => "default"),
    getSessionSummaries: vi.fn(async () => []),
    updatePermissionMode: vi.fn(async () => undefined),
    updateMetadata: vi.fn(async () => ({ id: "thread-1", sessionId: "thread-1", title: "Renamed", defaultTitle: "Remote", remarkTitle: "Renamed", summary: "summary", workspace: "/remote/work", createdAt: "2026-12-21T00:00:00.000Z", updatedAt: "2026-12-21T00:00:00.000Z", status: "history", cliVersion: null, source: null }))
  };
  const context = {
    host: { id: "oracle", name: "Oracle", transport, sshAlias: transport === "ssh" ? "oracle.server4" : undefined, codexCliPath: "codex" },
    runtime: {
      runtimeManager,
      getSnapshot: () => ({ codexCliVersion: "0.169.0", codexVersionError: null, appServer: { status: "ready", pid: 1, transport, target: transport === "ssh" ? "oracle.server4" : null, lastError: null, initialized: true }, connection: { state: "ready", attempt: 0, maxAttempts: 5, nextRetryAt: null, lastAttemptAt: null, lastSuccessAt: "2026-12-21T00:00:00.000Z", lastFailureAt: null, lastError: null }, runtimeReload: {} }),
      checkConnection: vi.fn(async () => ({ ok: true, latencyMs: 12, error: null })),
      ensureReady: vi.fn(async () => undefined)
    },
    sessionService, sessionModelService: { resolveForTurn: vi.fn(async () => undefined), resolveForResume: vi.fn(async () => undefined), updateSelection: vi.fn(async () => ({ confirmationPending: false })) },
    modelCatalog: { list: vi.fn(async () => ({ models: [] })), invalidate: vi.fn() }, jsonlSessionParser: undefined,
    taskStore: {
      sessionIds: vi.fn(async () => []), list: vi.fn(async () => []), create: vi.fn(async () => ({ id: "task-1" })),
      get: vi.fn(async () => ({ id: "task-1", name: "Remote task", pinned: false, sessionIds: [], sessionCount: 0, recentSessionId: null, recentSessionTitle: null, updatedAt: "2026-12-21T00:00:00.000Z", sessions: [] })),
      update: vi.fn(async () => ({ id: "task-1", name: "Remote task", pinned: true, sessionIds: [], updatedAt: "2026-12-21T00:00:00.000Z" })),
      addSession: vi.fn()
    }
  } as any;
  const registry = { get: vi.fn((id: string) => id === "oracle" ? context : null), getDefault: () => context, snapshots: () => [{ id: "oracle", name: "Oracle", transport, sshAlias: transport === "ssh" ? "oracle.server4" : null, codexCliPath: "codex", codexCliVersion: "0.169.0", codexVersionError: null, appServer: context.runtime.getSnapshot().appServer }] } as any;
  const app = Fastify();
  app.addHook("onRequest", async (request) => { request.authUser = ownerIdentity(); });
  registerHostRoutes(app, registry);
  return { app, context, runtimeManager };
}

describe("host routes", () => {
  it("lists configured hosts and exposes host-scoped sessions", async () => {
    const { app } = makeApp();
    const hosts = await app.inject({ method: "GET", url: "/api/hosts" });
    expect(hosts.statusCode).toBe(200);
    expect(hosts.json().defaultHostId).toBe("oracle");
    const sessions = await app.inject({ method: "GET", url: "/api/hosts/oracle/sessions?compact=true" });
    expect(sessions.statusCode).toBe(200);
    expect(sessions.json().sessions[0]).toMatchObject({ id: "thread-1", hostId: "oracle" });
  });

  it("routes create, detail and input to the selected host runtime", async () => {
    const { app, runtimeManager } = makeApp();
    const created = await app.inject({ method: "POST", url: "/api/hosts/oracle/sessions", payload: { cwd: "/remote/work" } });
    expect(created.statusCode).toBe(201);
    expect(created.json().session.hostId).toBe("oracle");
    const detail = await app.inject({ method: "GET", url: "/api/hosts/oracle/sessions/thread-1?turns=false" });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().session.hostId).toBe("oracle");
    const input = await app.inject({ method: "POST", url: "/api/hosts/oracle/sessions/thread-1/input", payload: { text: "hello" } });
    expect(input.statusCode).toBe(200);
    expect(runtimeManager.sendInput).toHaveBeenCalledWith("thread-1", expect.objectContaining({ text: "hello", permissionMode: "default" }));
  });

  it("queues text on an externally owned SSH session without desktop settings or model overrides", async () => {
    const { app, runtimeManager, context } = makeApp(true);
    const input = await app.inject({ method: "POST", url: "/api/hosts/oracle/sessions/thread-1/input", payload: { text: "继续远程会话", useDesktopSettings: true } });
    expect(input.statusCode).toBe(202);
    expect(input.json().error).toBeUndefined();
    expect(runtimeManager.sendInput).toHaveBeenCalledWith("thread-1", expect.objectContaining({
      text: "继续远程会话",
      permissionMode: "default",
      modelOverride: undefined,
      allowExternalQueue: true
    }));
    expect(context.sessionModelService.resolveForTurn).not.toHaveBeenCalled();
    await app.close();
  });

  it("keeps desktop settings for a local host-scoped external queue", async () => {
    const { app, runtimeManager, context } = makeApp(true, "local");
    const input = await app.inject({ method: "POST", url: "/api/hosts/oracle/sessions/thread-1/input", payload: { text: "继续本机桌面会话", useDesktopSettings: true } });
    expect(input.statusCode).toBe(202);
    expect(runtimeManager.sendInput).toHaveBeenCalledWith("thread-1", expect.objectContaining({
      text: "继续本机桌面会话",
      permissionMode: undefined,
      useDesktopSettings: true,
      modelOverride: undefined,
      allowExternalQueue: true
    }));
    expect(context.sessionModelService.resolveForTurn).not.toHaveBeenCalled();
    await app.close();
  });

  it("reports connection diagnostics and supports host-scoped reconnect", async () => {
    const { app, context } = makeApp();
    const health = await app.inject({ method: "GET", url: "/api/hosts/oracle/health" });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toMatchObject({ ok: true, latencyMs: 12, connection: { state: "ready" } });
    const reconnect = await app.inject({ method: "POST", url: "/api/hosts/oracle/runtime/reconnect", payload: {} });
    expect(reconnect.statusCode).toBe(200);
    expect(context.runtime.ensureReady).toHaveBeenCalledWith(15_000);
  });

  it("keeps task data scoped to the selected host", async () => {
    const { app } = makeApp();
    const created = await app.inject({ method: "POST", url: "/api/hosts/oracle/tasks", payload: { name: "Remote task" } });
    expect(created.statusCode).toBe(201);
    const listed = await app.inject({ method: "GET", url: "/api/hosts/oracle/tasks" });
    expect(listed.statusCode).toBe(200);
    expect(listed.json()).toHaveProperty("tasks");
  });

  it("does not pretend local filesystem features work on an SSH host", async () => {
    const { app } = makeApp();
    const response = await app.inject({ method: "GET", url: "/api/hosts/oracle/sessions/thread-1/files?path=/remote/work/a.txt" });
    expect(response.statusCode).toBe(501);
    expect(response.json().error.code).toBe("REMOTE_FILE_DOWNLOAD_UNSUPPORTED");
  });

  it("rejects unknown hosts", async () => {
    const { app } = makeApp();
    const response = await app.inject({ method: "GET", url: "/api/hosts/missing/health" });
    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe("HOST_NOT_FOUND");
  });
});

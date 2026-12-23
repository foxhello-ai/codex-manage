import type { ApiErrorBody, ApprovalDecision, ApprovalResponse, Collaborator, CollaboratorsResponse, CreateCollaboratorResponse, CreateSessionResponse, CreateTaskResponse, CreateTaskSessionResponse, HealthStatus, HostSummary, InputResponse, LoginAccountsResponse, ModelCatalogResponse, ModelProviderDiscoveryResponse, ModelProviderInput, ModelProviderSummary, ResponseParserConfig, ModelSelectionResponse, PublicConfig, RuntimeReloadResponse, RuntimeResponse, SessionBranchMode, SessionBranchResponse, SessionCommandsResponse, SessionDetailResponse, SessionHistoryContinuationResponse, SessionMetadataResponse, SessionPermissionMode, SessionsResponse, TaskDetailResponse, TasksResponse, UpdateModelSelectionInput, UserSession } from "./models";

export class ApiRequestError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly code: string,
    readonly details?: unknown
  ) {
    super(message);
    this.name = "ApiRequestError";
  }
}

export function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  return requestApi<T>(path, init, true);
}

async function requestApi<T>(path: string, init: RequestInit | undefined, retryRuntimeRead: boolean): Promise<T> {
  const response = await fetch(path, {
    credentials: "include",
    headers: {
      "content-type": "application/json",
      ...init?.headers
    },
    ...init
  });

  if (!response.ok) {
    let body: ApiErrorBody | undefined;
    try {
      body = (await response.json()) as ApiErrorBody;
    } catch {
      body = undefined;
    }
    // Config reload stops in-flight app-server reads. Retry only that known transient
    // failure; writes and unrelated 503 responses must surface without replaying.
    if (retryRuntimeRead && (init?.method ?? "GET").toUpperCase() === "GET" && response.status === 503
      && ["CODEX_APP_SERVER_UNAVAILABLE", "TASK_LIST_FAILED", "TASK_DETAIL_FAILED"].includes(body?.error?.code ?? "")
      && /^(?:app-server stopped|Codex app-server is not ready)$/i.test(body?.error?.message ?? "")
      && !init?.signal?.aborted) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      return requestApi<T>(path, init, false);
    }
    throw new ApiRequestError(
      body?.error?.message ?? `Request failed: ${response.status}`,
      response.status,
      body?.error?.code ?? "REQUEST_FAILED",
      body?.error?.details
    );
  }

  return (await response.json()) as T;
}

export function getMe(): Promise<UserSession> {
  return apiRequest<UserSession>("/api/me");
}

export function getPublicConfig(): Promise<PublicConfig> {
  return apiRequest<PublicConfig>("/api/config");
}

export function getHealthStatus(): Promise<HealthStatus> {
  return apiRequest<HealthStatus>("/api/health");
}

export function login(password: string, accountId = "owner"): Promise<UserSession> {
  return apiRequest<UserSession>("/api/login", {
    method: "POST",
    body: JSON.stringify({ password, accountId })
  });
}

export function getLoginAccounts(): Promise<LoginAccountsResponse> {
  return apiRequest<LoginAccountsResponse>("/api/child-accounts");
}

export function logout(): Promise<UserSession> {
  return apiRequest<UserSession>("/api/logout", {
    method: "POST",
    body: JSON.stringify({})
  });
}


export type HostsResponse = { hosts: HostSummary[]; defaultHostId: string };

export function getHosts(): Promise<HostsResponse> {
  return apiRequest<HostsResponse>("/api/hosts");
}

export type SshConfigResponse = { path: string; available: boolean; entries: import("./models").SshConfigEntry[] };

export function getSshConfigEntries(): Promise<SshConfigResponse> {
  return apiRequest<SshConfigResponse>("/api/hosts/ssh-config");
}

export type HostConnectionTestInput = {
  sshAlias?: string;
  sshHost?: string;
  sshPort?: number;
  sshUser?: string;
  sshAuthMethod?: import("./models").SshAuthMethod;
  sshPassword?: string;
  sshPrivateKey?: string;
  remoteCodexCliPath?: string;
};
export type HostConnectionTestResult = { ok: boolean; sshAlias: string | null; target?: string; remoteCodexCliPath: string; latencyMs: number; output: string | null; error: string | null };


export function testHostConnection(input: HostConnectionTestInput): Promise<HostConnectionTestResult> {
  return apiRequest<HostConnectionTestResult>("/api/hosts/test-ssh", { method: "POST", body: JSON.stringify(input) });
}

export function testHost(hostId: string): Promise<HostConnectionTestResult> {
  return apiRequest<HostConnectionTestResult>(`/api/hosts/${encodeURIComponent(hostId)}/test`, { method: "POST", body: JSON.stringify({}) });
}

export type CreateHostInput = {
  name: string;
  sshAlias?: string;
  sshHost?: string;
  sshPort?: number;
  sshUser?: string;
  sshAuthMethod?: import("./models").SshAuthMethod;
  sshPassword?: string;
  sshPrivateKey?: string;
  remoteCodexCliPath?: string;
};

export function createHost(input: CreateHostInput): Promise<{ host: HostSummary }> {
  return apiRequest<{ host: HostSummary }>("/api/hosts", {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export function getHostHealth(hostId: string): Promise<HealthStatus> {
  return apiRequest<HealthStatus>(`/api/hosts/${encodeURIComponent(hostId)}/health`);
}

export function reconnectHost(hostId: string): Promise<{ runtime: RuntimeResponse["runtime"] }> {
  return apiRequest<{ runtime: RuntimeResponse["runtime"] }>(`/api/hosts/${encodeURIComponent(hostId)}/runtime/reconnect`, {
    method: "POST",
    body: JSON.stringify({})
  });
}

function sessionApiPath(hostId: string | undefined, suffix: string): string {
  return hostId ? `/api/hosts/${encodeURIComponent(hostId)}/sessions${suffix}` : `/api/sessions${suffix}`;
}

function taskApiPath(hostId: string | undefined, suffix: string): string {
  return hostId ? `/api/hosts/${encodeURIComponent(hostId)}/tasks${suffix}` : `/api/tasks${suffix}`;
}

export function getSessions(search?: string, options: { paginated?: boolean; limit?: number; cursor?: string; archive?: "all" | "active" | "archived"; signal?: AbortSignal; hostId?: string } = {}): Promise<SessionsResponse> {
  const params = new URLSearchParams();
  if (search?.trim()) params.set("search", search.trim());
  params.set("compact", "true");
  if (options.paginated) params.set("paginated", "true");
  if (options.limit) params.set("limit", String(options.limit));
  if (options.cursor) params.set("cursor", options.cursor);
  if (options.archive) params.set("archive", options.archive);
  return apiRequest<SessionsResponse>(`${options.hostId ? `/api/hosts/${encodeURIComponent(options.hostId)}/sessions` : "/api/sessions"}?${params.toString()}`, { signal: options.signal });
}

export function createSession(cwd: string, hostId?: string): Promise<CreateSessionResponse> {
  return apiRequest<CreateSessionResponse>(hostId ? `/api/hosts/${encodeURIComponent(hostId)}/sessions` : "/api/sessions", {
    method: "POST",
    body: JSON.stringify({ cwd })
  });
}

export function getTasks(hostId?: string): Promise<TasksResponse> {
  return apiRequest<TasksResponse>(taskApiPath(hostId, ""));
}

export function createTask(name: string, hostId?: string): Promise<CreateTaskResponse> {
  return apiRequest<CreateTaskResponse>(taskApiPath(hostId, ""), { method: "POST", body: JSON.stringify({ name }) });
}

export function getTask(taskId: string, hostId?: string): Promise<TaskDetailResponse> {
  return apiRequest<TaskDetailResponse>(taskApiPath(hostId, `/${encodeURIComponent(taskId)}`));
}

export function updateTask(taskId: string, input: { name?: string; pinned?: boolean }, hostId?: string): Promise<TaskDetailResponse> {
  return apiRequest<TaskDetailResponse>(taskApiPath(hostId, `/${encodeURIComponent(taskId)}`), { method: "PATCH", body: JSON.stringify(input) });
}

export function attachSessionToTask(taskId: string, sessionId: string, hostId?: string): Promise<TaskDetailResponse> {
  return apiRequest<TaskDetailResponse>(taskApiPath(hostId, `/${encodeURIComponent(taskId)}/sessions/${encodeURIComponent(sessionId)}`), { method: "POST", body: JSON.stringify({}) });
}

export function createTaskSession(taskId: string, cwd: string, hostId?: string): Promise<CreateTaskSessionResponse> {
  return apiRequest<CreateTaskSessionResponse>(taskApiPath(hostId, `/${encodeURIComponent(taskId)}/sessions`), { method: "POST", body: JSON.stringify({ cwd }) });
}

export function recoverTask(taskId: string, hostId?: string): Promise<TaskDetailResponse & { runtime: RuntimeResponse["runtime"] }> {
  return apiRequest<TaskDetailResponse & { runtime: RuntimeResponse["runtime"] }>(taskApiPath(hostId, `/${encodeURIComponent(taskId)}/recover`), { method: "POST", body: JSON.stringify({}) });
}

export function getCollaborators(): Promise<CollaboratorsResponse> {
  return apiRequest<CollaboratorsResponse>("/api/collaborators");
}

export function createCollaborator(input: { displayName: string; localEmail: string; password?: string }): Promise<CreateCollaboratorResponse> {
  return apiRequest<CreateCollaboratorResponse>("/api/collaborators", {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export function updateCollaboratorStatus(userId: string, active: boolean): Promise<{ collaborator: Collaborator }> {
  return apiRequest<{ collaborator: Collaborator }>(`/api/collaborators/${encodeURIComponent(userId)}`, {
    method: "PATCH",
    body: JSON.stringify({ active })
  });
}

export function updateCollaboratorGrants(userId: string, sessionIds: string[]): Promise<{ collaborator: Collaborator }> {
  return apiRequest<{ collaborator: Collaborator }>(`/api/collaborators/${encodeURIComponent(userId)}/grants`, {
    method: "PUT",
    body: JSON.stringify({ sessionIds })
  });
}

export function getResponseParsers(): Promise<{ parsers: ResponseParserConfig[] }> {
  return apiRequest<{ parsers: ResponseParserConfig[] }>("/api/response-parsers");
}

export function saveResponseParser(input: Omit<ResponseParserConfig, "builtin" | "createdAt" | "updatedAt"> & { id?: string }): Promise<{ parser: ResponseParserConfig }> {
  return apiRequest<{ parser: ResponseParserConfig }>("/api/response-parsers" + (input.id ? `/${encodeURIComponent(input.id)}` : ""), {
    method: input.id ? "PATCH" : "POST",
    body: JSON.stringify(input)
  });
}

export function deleteResponseParser(parserId: string): Promise<{ deleted: boolean }> {
  return apiRequest<{ deleted: boolean }>(`/api/response-parsers/${encodeURIComponent(parserId)}`, { method: "DELETE" });
}

export function getModelProviders(hostId?: string): Promise<{ providers: ModelProviderSummary[] }> {
  const path = hostId ? `/api/hosts/${encodeURIComponent(hostId)}/model-providers` : "/api/model-providers";
  return apiRequest<{ providers: ModelProviderSummary[] }>(path);
}

export function saveModelProvider(input: ModelProviderInput & { id?: string }, hostId?: string): Promise<{ provider: ModelProviderSummary; restartRequired?: boolean }> {
  const path = hostId ? `/api/hosts/${encodeURIComponent(hostId)}/model-providers` : "/api/model-providers";
  return apiRequest<{ provider: ModelProviderSummary }>(path, { method: input.id ? "PATCH" : "POST", body: JSON.stringify(input) });
}

export function deleteModelProvider(providerId: string, hostId?: string): Promise<{ deleted: boolean }> {
  const path = hostId ? `/api/hosts/${encodeURIComponent(hostId)}/model-providers/${encodeURIComponent(providerId)}` : `/api/model-providers/${encodeURIComponent(providerId)}`;
  return apiRequest<{ deleted: boolean }>(path, { method: "DELETE" });
}

export function testModelProvider(providerId: string, hostId?: string): Promise<{ ok: boolean; status: number | null; modelCount: number | null; error: string | null }> {
  const path = hostId ? `/api/hosts/${encodeURIComponent(hostId)}/model-providers/${encodeURIComponent(providerId)}/test` : `/api/model-providers/${encodeURIComponent(providerId)}/test`;
  return apiRequest(path, { method: "POST", body: JSON.stringify({}) });
}

export function discoverModelProvider(input: ModelProviderInput & { id?: string }, hostId?: string): Promise<ModelProviderDiscoveryResponse> {
  const path = hostId ? `/api/hosts/${encodeURIComponent(hostId)}/model-providers/discover` : "/api/model-providers/discover";
  return apiRequest<ModelProviderDiscoveryResponse>(path, { method: "POST", body: JSON.stringify(input) });
}

export function getModels(forceRefresh = false, hostId?: string): Promise<ModelCatalogResponse> {
  const path = hostId ? `/api/hosts/${encodeURIComponent(hostId)}/models` : "/api/models";
  return apiRequest<ModelCatalogResponse>(`${path}${!hostId && forceRefresh ? "?refresh=true" : ""}`);
}

export function reloadRuntime(): Promise<RuntimeReloadResponse> {
  return apiRequest<RuntimeReloadResponse>("/api/runtime/reload", {
    method: "POST",
    body: JSON.stringify({})
  });
}

export function getSessionDetail(sessionId: string, includeTurns = true, history?: { turnLimit: number; turnCursor?: string; historyVersion?: string }, hostId?: string): Promise<SessionDetailResponse> {
  const params = new URLSearchParams();
  if (!includeTurns) params.set("turns", "false");
  if (includeTurns && history) {
    params.set("turnLimit", String(history.turnLimit));
    if (history.turnCursor) params.set("turnCursor", history.turnCursor);
    if (history.historyVersion) params.set("historyVersion", history.historyVersion);
  }
  const query = params.size ? `?${params}` : "";
  return apiRequest<SessionDetailResponse>(`${sessionApiPath(hostId, `/${encodeURIComponent(sessionId)}`)}${query}`);
}

export function getSessionCommands(sessionId: string, hostId?: string): Promise<SessionCommandsResponse> {
  return apiRequest<SessionCommandsResponse>(`${sessionApiPath(hostId, `/${encodeURIComponent(sessionId)}/commands`)}`);
}

export function updateSessionMetadata(sessionId: string, remarkTitle: string | null, hostId?: string): Promise<SessionMetadataResponse> {
  return apiRequest<SessionMetadataResponse>(`${sessionApiPath(hostId, `/${encodeURIComponent(sessionId)}/metadata`)}`, {
    method: "PATCH",
    body: JSON.stringify({ remarkTitle })
  });
}

export function updateSessionModel(sessionId: string, input: UpdateModelSelectionInput, hostId?: string): Promise<ModelSelectionResponse> {
  return apiRequest<ModelSelectionResponse>(`${sessionApiPath(hostId, `/${encodeURIComponent(sessionId)}/model`)}`, {
    method: "PATCH",
    body: JSON.stringify(input)
  });
}

export function getSessionRuntime(sessionId: string, hostId?: string): Promise<RuntimeResponse> {
  return apiRequest<RuntimeResponse>(`${sessionApiPath(hostId, `/${encodeURIComponent(sessionId)}/runtime`)}`);
}

export function resumeSession(sessionId: string, permissionMode?: SessionPermissionMode, hostId?: string): Promise<RuntimeResponse> {
  return apiRequest<RuntimeResponse>(`${sessionApiPath(hostId, `/${encodeURIComponent(sessionId)}/resume`)}`, {
    method: "POST",
    body: JSON.stringify(permissionMode ? { permissionMode } : {})
  });
}

export function sendSessionInput(sessionId: string, text: string, permissionMode?: SessionPermissionMode, clientRequestId?: string, attachmentPaths?: string[], useDesktopSettings = false, hostId?: string): Promise<InputResponse> {
  return apiRequest<InputResponse>(`${sessionApiPath(hostId, `/${encodeURIComponent(sessionId)}/input`)}`, {
    method: "POST",
    body: JSON.stringify({ text, ...(permissionMode ? { permissionMode } : {}), clientRequestId, attachmentPaths, useDesktopSettings })
  });
}

export type UploadedSessionAttachment = { name: string; mimeType: string; size: number; path: string };

export async function uploadSessionAttachment(sessionId: string, cwd: string, file: File, hostId?: string): Promise<{ attachment: UploadedSessionAttachment }> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return apiRequest<{ attachment: UploadedSessionAttachment }>(sessionApiPath(hostId, `/${encodeURIComponent(sessionId)}/attachments`), {
    method: "POST",
    body: JSON.stringify({ cwd, name: file.name, mimeType: file.type || "application/octet-stream", size: file.size, data: btoa(binary) })
  });
}

export function branchSession(sessionId: string, mode: SessionBranchMode, hostId?: string): Promise<SessionBranchResponse> {
  return apiRequest<SessionBranchResponse>(`${sessionApiPath(hostId, `/${encodeURIComponent(sessionId)}/branch`)}`, {
    method: "POST",
    body: JSON.stringify({ mode })
  });
}

export function continueSessionFromHistory(
  sourceSessionId: string,
  input: { cwd: string; sourceTitle: string; text: string; permissionMode?: SessionPermissionMode },
  hostId?: string
): Promise<SessionHistoryContinuationResponse> {
  return apiRequest<SessionHistoryContinuationResponse>(
    sessionApiPath(hostId, `/${encodeURIComponent(sourceSessionId)}/continue-from-history`),
    {
      method: "POST",
      body: JSON.stringify(input)
    }
  );
}

export function submitApproval(
  sessionId: string,
  approvalId: string,
  decision: ApprovalDecision,
  answers?: Record<string, string[]>,
  hostId?: string
): Promise<ApprovalResponse> {
  return apiRequest<ApprovalResponse>(
    sessionApiPath(hostId, `/${encodeURIComponent(sessionId)}/approvals/${encodeURIComponent(approvalId)}`),
    {
      method: "POST",
      body: JSON.stringify({ decision, answers })
    }
  );
}

export function getSessionWebSocketUrl(sessionId: string, afterSeq?: number, hostId?: string): string {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  const params = new URLSearchParams();
  if (afterSeq && afterSeq > 0) params.set("afterSeq", String(afterSeq));
  const path = sessionApiPath(hostId, `/${encodeURIComponent(sessionId)}/ws`);
  return `${protocol}//${window.location.host}${path}${params.size ? `?${params.toString()}` : ""}`;
}

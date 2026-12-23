import type { CodexAppServerClient } from "./CodexAppServerClient";
import type { SessionMetadataStore } from "./SessionMetadataStore";
import type { SessionModelState, SessionPermissionMode } from "../../shared/models";
import type { JsonlSessionParser } from "./JsonlSessionParser";
import type { ModelCatalogService } from "./ModelCatalogService";
import type { RuntimeManager } from "./RuntimeManager";
import { sanitizeModelError } from "../modelErrors";
import { stripAmbientBrowserContext } from "../../shared/messageText";
import { performance } from "node:perf_hooks";
import { stat } from "node:fs/promises";
import type { DesktopHistoryPage } from "../../shared/desktopQuestions";

export type SessionStatus = "history" | "starting" | "running" | "waiting_input" | "waiting_user" | "waiting_approval" | "exited" | "failed";

export type SessionSummary = {
  id: string;
  sessionId: string;
  title: string;
  defaultTitle: string;
  remarkTitle: string | null;
  summary: string;
  workspace: string;
  createdAt: string;
  updatedAt: string;
  status: SessionStatus;
  cliVersion: string | null;
  source: string | null;
};

export type SessionDetail = SessionSummary & {
  path: string | null;
  modelProvider: string | null;
  historyMode: string | null;
  modelState: SessionModelState;
  turns: SessionTurn[];
  historyPage?: { nextCursor: string | null; version: string | null; unchanged: boolean };
};

export type SessionTurn = {
  id: string;
  status: string;
  error: string | null;
  startedAt: string;
  completedAt: string | null;
  durationMs: number | null;
  items: SessionTurnItem[];
};

export type SessionTurnItem =
  | { id: string; type: "user_message"; text: string; clientId?: string | null }
  | { id: string; type: "agent_message"; text: string; phase: string | null; delivery?: string | null; questions?: Array<{ title: string; options: string[] }> }
  | { id: string; type: "file_change"; status: string | null; changes: SessionFileChange[] }
  | { id: string; type: "context_compaction" }
  | { id: string; type: "unknown"; rawType: string | null };

export type SessionFileChange = {
  path: string;
  kind: string | null;
  diff: string | null;
};

type ThreadListResponse = {
  data?: unknown[];
  nextCursor?: string | null;
};

type ThreadReadResponse = {
  thread?: unknown;
};

export type SessionArchiveFilter = "all" | "active" | "archived";

type ListSessionsParams = {
  search?: string;
  limit?: number;
  archive?: SessionArchiveFilter;
};

type GetSessionDetailParams = {
  includeTurns?: boolean;
  turnLimit?: number;
  turnCursor?: string;
  historyVersion?: string;
};

type MetadataStore = {
  getAll(): Promise<Record<string, { remarkTitle: string | null }>>;
  get?(sessionId: string): Promise<{
    remarkTitle: string | null;
    permissionMode?: SessionPermissionMode;
    modelSelection: {
      mode: "follow_session" | "override";
      preferredModel: string | null;
      preferredReasoningEffort: string | null;
      updatedAt: string | null;
    };
  }>;
  update(sessionId: string, metadata: { remarkTitle: string | null }): Promise<{ remarkTitle: string | null }>;
  updatePermissionMode?(sessionId: string, permissionMode: SessionPermissionMode): Promise<unknown>;
};

const DEFAULT_SESSION_SCAN_LIMIT = Number.MAX_SAFE_INTEGER;
const SESSION_PAGE_SIZE = 100;

export class SessionService {
  private readonly titles = new Map<string, string>();

  cachedTitle(threadId: string) { return this.titles.get(threadId); }

  private readonly listRequests = new Map<string, Promise<ThreadListResponse>>();
  private readonly listCache = new Map<string, { expiresAt: number; threads: unknown[] }>();
  private readonly scanRequests = new Map<string, Promise<unknown[]>>();
  private readonly detailRequests = new Map<string, Promise<SessionDetail>>();

  constructor(
    private readonly appServer: Pick<CodexAppServerClient, "request" | "getSnapshot">,
    private readonly metadataStore?: MetadataStore,
    private readonly jsonlParser?: Pick<JsonlSessionParser, "readModelState">,
    private readonly modelCatalog?: Pick<ModelCatalogService, "isModelSupportedFromCache">,
    private readonly runtimeManager?: Pick<RuntimeManager, "getRuntime">,
    private readonly desktopHistory?: { readHistory(threadId: string, limit: number): Promise<DesktopHistoryPage | null> }
  ) {}

  async listSessions(params: ListSessionsParams = {}): Promise<SessionSummary[]> {
    this.assertReady();

    const scanLimit = DEFAULT_SESSION_SCAN_LIMIT;
    const threads = await this.scanThreads(scanLimit, params.archive ?? "active");

    const metadata = await this.readMetadata();
    const searchTerm = params.search?.trim().toLocaleLowerCase() ?? "";
    const sessions = deduplicateSessions(
      threads
        .map((thread) => this.toSummary(thread, metadata))
        .filter((session): session is SessionSummary => session !== null)
    );

    if (!searchTerm) return params.limit ? sessions.slice(0, params.limit) : sessions;

    const matched = sessions.filter((session) => matchesSearch(session, searchTerm));
    return params.limit ? matched.slice(0, params.limit) : matched;
  }

  // Recent sessions use the app-server cursor directly: the first screen needs one page.
  async listSessionPage(params: { limit?: number; cursor?: string; archive?: SessionArchiveFilter } = {}): Promise<{ sessions: SessionSummary[]; nextCursor: string | null }> {
    this.assertReady();
    const [response, metadata] = await Promise.all([
      this.requestThreadPage(params.limit ?? 30, params.cursor ?? null, params.archive ?? "active"),
      this.readMetadata()
    ]);
    return {
      sessions: deduplicateSessions((response.data ?? [])
        .map((thread) => this.toSummary(thread, metadata))
        .filter((session): session is SessionSummary => session !== null)),
      nextCursor: readString(response.nextCursor)
    };
  }

  async getSessionSummaries(sessionIds: string[]): Promise<SessionSummary[]> {
    this.assertReady();
    const metadata = await this.readMetadata();
    const ids = [...new Set(sessionIds)];
    const summaries: SessionSummary[] = [];
    // Tasks usually reference only a handful of sessions. Avoid scanning unrelated history.
    for (let offset = 0; offset < ids.length; offset += 4) {
      const batch = await Promise.all(ids.slice(offset, offset + 4).map(async (threadId) => {
        try {
          const response = await this.appServer.request<ThreadReadResponse>("thread/read", { threadId, includeTurns: false });
          return this.toSummary(response.thread, metadata);
        } catch (error) {
          if (error instanceof Error && /(?:not found|no rollout found|does not exist)/i.test(error.message)) return null;
          throw error;
        }
      }));
      summaries.push(...batch.filter((item): item is SessionSummary => item !== null));
    }
    return summaries;
  }

  invalidateList(): void {
    this.listCache.clear();
    this.scanRequests.clear();
  }

  private requestThreadPage(limit: number, cursor: string | null, archive: SessionArchiveFilter = "active", includeAllProviders = false): Promise<ThreadListResponse> {
    const key = JSON.stringify([this.appServer.getSnapshot().pid, limit, cursor, archive, includeAllProviders]);
    const existing = this.listRequests.get(key);
    if (existing) return existing;
    const request = this.appServer.request<ThreadListResponse>("thread/list", {
      cursor, limit, sortDirection: "desc", sortKey: "updated_at",
      archived: archive === "archived",
      ...(includeAllProviders ? { modelProviders: [] } : {}),
      searchTerm: null
    });
    this.listRequests.set(key, request);
    void request.finally(() => {
      if (this.listRequests.get(key) === request) this.listRequests.delete(key);
    }).catch(() => undefined);
    return request;
  }

  private async scanThreads(scanLimit: number, archive: SessionArchiveFilter): Promise<unknown[]> {
    const key = `${this.appServer.getSnapshot().pid}:${scanLimit}:${archive}`;
    const cached = this.listCache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.threads;
    const existing = this.scanRequests.get(key);
    if (existing) return existing;
    let request!: Promise<unknown[]>;
    request = (async () => {
      const threads: unknown[] = [];
      const states: SessionArchiveFilter[] = archive === "all" ? ["active", "archived"] : [archive];
      for (const state of states) {
        const seenCursors = new Set<string>();
        let cursor: string | null = null;
        while (threads.length < scanLimit) {
          const response = await this.requestThreadPage(Math.min(SESSION_PAGE_SIZE, scanLimit - threads.length), cursor, state, archive === "all");
          threads.push(...(response.data ?? []));
          cursor = readString(response.nextCursor);
          if (!cursor || seenCursors.has(cursor)) break;
          seenCursors.add(cursor);
        }
      }
      // Never cache across an explicit invalidation or failed request.
      if (this.scanRequests.get(key) === request) {
        this.listCache.clear();
        this.listCache.set(key, { threads, expiresAt: Date.now() + 5_000 });
      }
      return threads;
    })();
    this.scanRequests.set(key, request);
    try { return await request; }
    finally { if (this.scanRequests.get(key) === request) this.scanRequests.delete(key); }
  }

  async getSessionDetail(sessionId: string, params: GetSessionDetailParams = {}): Promise<SessionDetail> {
    const includeTurns = params.includeTurns ?? true;
    const requestKey = JSON.stringify([sessionId, includeTurns, params.turnLimit, params.turnCursor, params.historyVersion]);
    const existing = this.detailRequests.get(requestKey);
    if (existing) return existing;

    const request = this.readSessionDetail(sessionId, includeTurns, params);
    this.detailRequests.set(requestKey, request);
    void request.then(() => {
      if (this.detailRequests.get(requestKey) === request) this.detailRequests.delete(requestKey);
    }, () => {
      if (this.detailRequests.get(requestKey) === request) this.detailRequests.delete(requestKey);
    });
    return request;
  }

  private async readSessionDetail(sessionId: string, includeTurns: boolean, params: GetSessionDetailParams): Promise<SessionDetail> {
    this.assertReady();

    const startedAt = performance.now();
    const [response, metadata] = await Promise.all([
      this.appServer.request<ThreadReadResponse>("thread/read", {
        threadId: sessionId,
        includeTurns: includeTurns && !params.turnLimit
      }),
      this.readMetadata()
    ]);
    const summary = this.toSummary(response.thread, metadata);
    if (!summary || (summary.id !== sessionId && summary.sessionId !== sessionId)) {
      throw new Error("Session not found");
    }

    const thread = response.thread && typeof response.thread === "object" ? (response.thread as Record<string, unknown>) : {};
    let historyPage: SessionDetail["historyPage"];
    let liveTurns: SessionTurn[] | undefined;
    const desktopPage = includeTurns && params.turnLimit && !params.turnCursor
      && this.runtimeManager?.getRuntime(sessionId)?.executionSource !== "manage"
      ? await this.desktopHistory?.readHistory(sessionId, params.turnLimit) : null;
    if (desktopPage) {
      const unchanged = params.historyVersion === desktopPage.version;
      liveTurns = unchanged ? [] : desktopPage.turns;
      historyPage = { nextCursor: desktopPage.nextCursor, version: desktopPage.version, unchanged };
    } else if (includeTurns && params.turnLimit) {
      const isRemote = this.appServer.getSnapshot().transport === "ssh";
      const signature = !isRemote && typeof thread.path === "string" ? await stat(thread.path).catch(() => null) : null;
      // Local rollout files have a durable size/mtime signature. Remote hosts
      // cannot be read by the management process, so use app-server metadata
      // as the cache version and fetch turns through RPC only when it changes.
      const remoteVersion = isRemote ? remoteHistoryVersion(thread) : null;
      const version = remoteVersion ?? (signature && thread.historyMode !== "paginated" ? `${signature.size}:${signature.mtimeMs}` : null);
      const unchanged = Boolean(!params.turnCursor && version && params.historyVersion === version);
      if (unchanged) {
        thread.turns = [];
        historyPage = { nextCursor: null, version, unchanged: true };
      } else {
        const page: { data: unknown[]; nextCursor?: string | null } = await this.appServer.request("thread/turns/list", {
          threadId: sessionId, cursor: params.turnCursor ?? null, limit: params.turnLimit, sortDirection: "desc", itemsView: "full"
        });
        thread.turns = [...page.data].reverse();
        historyPage = { nextCursor: page.nextCursor ?? null, version, unchanged: false };
      }
    } else if (includeTurns && thread.historyMode === "paginated") {
      const turns: unknown[] = [];
      let cursor: string | null = null;
      do {
        const page: { data: unknown[]; nextCursor?: string | null } = await this.appServer.request("thread/turns/list", {
          threadId: sessionId, cursor, limit: 100, sortDirection: "asc", itemsView: "full"
        });
        turns.push(...page.data);
        cursor = page.nextCursor ?? null;
      } while (cursor);
      thread.turns = turns;
    }
    const modelState = await this.buildModelState(sessionId, readString(thread.modelProvider));
    const elapsedMs = Math.round(performance.now() - startedAt);
    if (elapsedMs >= 250) {
      console.info("[session-detail] slow read", { sessionId, includeTurns, elapsedMs });
    }

    return {
      ...summary,
      path: readString(thread.path),
      modelProvider: readString(thread.modelProvider),
      historyMode: readString(thread.historyMode),
      modelState,
      ...(historyPage ? { historyPage } : {}),
      turns: liveTurns ?? readArray(thread.turns).map((turn, index) => toTurn(turn, index, sessionId))
    };
  }

  async updateMetadata(sessionId: string, remarkTitle: string | null): Promise<SessionSummary> {
    if (!this.metadataStore) {
      throw new Error("Session metadata store is not configured");
    }

    await this.metadataStore.update(sessionId, { remarkTitle });
    const [response, metadata] = await Promise.all([
      this.appServer.request<ThreadReadResponse>("thread/read", { threadId: sessionId, includeTurns: false }),
      this.readMetadata()
    ]);
    const summary = this.toSummary(response.thread, metadata);
    if (!summary || (summary.id !== sessionId && summary.sessionId !== sessionId)) throw new Error("Session not found");
    return summary;
  }

  async setRemarkTitle(sessionId: string, remarkTitle: string | null): Promise<void> {
    if (!this.metadataStore) {
      throw new Error("Session metadata store is not configured");
    }
    await this.metadataStore.update(sessionId, { remarkTitle });
  }

  async getPermissionMode(sessionId: string): Promise<SessionPermissionMode> {
    return (await this.metadataStore?.get?.(sessionId))?.permissionMode ?? "default";
  }

  async updatePermissionMode(sessionId: string, permissionMode: SessionPermissionMode): Promise<void> {
    if (!this.metadataStore?.updatePermissionMode) {
      throw new Error("Session permission metadata store is not configured");
    }
    await this.metadataStore.updatePermissionMode(sessionId, permissionMode);
  }

  private async buildModelState(sessionId: string, threadModelProvider: string | null): Promise<SessionModelState> {
    const [metadata, historical] = await Promise.all([
      this.metadataStore?.get?.(sessionId),
      this.jsonlParser?.readModelState(sessionId).catch(() => undefined)
    ]);
    const runtime = this.runtimeManager?.getRuntime(sessionId);
    const actualModel = runtime?.model ?? historical?.state.model ?? null;
    const actualModelProvider = runtime?.modelProvider ?? historical?.state.modelProvider ?? threadModelProvider;
    const actualReasoningEffort = runtime?.reasoningEffort ?? historical?.state.reasoningEffort ?? null;
    const actualModelSupported = actualModel && this.modelCatalog
      ? this.modelCatalog.isModelSupportedFromCache(actualModel)
      : null;

    const persisted = metadata?.modelSelection ?? {
      mode: "follow_session" as const,
      preferredModel: null,
      preferredModelProvider: null,
      preferredReasoningEffort: null,
      updatedAt: null
    };

    if (runtime && runtime.status !== "history") {
      return {
        ...runtime.modelSelection,
        actualModel,
        actualModelProvider,
        actualReasoningEffort,
        actualModelSupported
      };
    }

    return {
      ...persisted,
      actualModel,
      actualModelProvider,
      actualReasoningEffort,
      actualModelSupported,
      applied: persisted.mode === "override" && persisted.preferredModel === actualModel,
      confirmationPending: false,
      lastError: null
    };
  }

  private assertReady(): void {
    const snapshot = this.appServer.getSnapshot();
    if (snapshot.status !== "ready" || !snapshot.initialized) {
      throw new Error("Codex app-server is not ready");
    }
  }

  private async readMetadata(): Promise<Record<string, { remarkTitle: string | null }>> {
    return this.metadataStore ? this.metadataStore.getAll() : {};
  }

  private toSummary(thread: unknown, metadata: Record<string, { remarkTitle: string | null }>): SessionSummary | null {
    if (!thread || typeof thread !== "object") return null;
    const source = thread as Record<string, unknown>;
    const id = readString(source.id) ?? readString(source.sessionId);
    if (!id) return null;

    const sessionId = readString(source.sessionId) ?? id;
    const preview = readString(source.preview);
    const name = readString(source.name);
    const cwd = readString(source.cwd);
    const createdAt = readUnixSeconds(source.createdAt);
    const updatedAt = readUnixSeconds(source.updatedAt);
    const defaultTitle = name ?? makeTitle(preview, id);
    const remarkTitle = metadata[id]?.remarkTitle ?? metadata[sessionId]?.remarkTitle ?? null;
    this.titles.set(id, (remarkTitle ?? defaultTitle).slice(0, 120));
    if (this.titles.size > 2000) this.titles.delete(this.titles.keys().next().value!);

    return {
      id,
      sessionId,
      title: remarkTitle ?? defaultTitle,
      defaultTitle,
      remarkTitle,
      summary: preview ?? "无摘要",
      workspace: cwd ?? "未知工作目录",
      createdAt,
      updatedAt,
      status: mapThreadStatus(source.status),
      cliVersion: readString(source.cliVersion),
      source: readSource(source.source)
    };
  }
}

export function toTurn(value: unknown, index: number, sessionId: string): SessionTurn {
  const source = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return {
    id: readString(source.id) ?? `turn-${index + 1}`,
    status: readString(source.status) ?? "unknown",
    error: readError(source.error),
    startedAt: readUnixSeconds(source.startedAt),
    completedAt: readNullableUnixSeconds(source.completedAt),
    durationMs: readNumber(source.durationMs),
    items: readArray(source.items).map((item, itemIndex) => toTurnItem(item, itemIndex, sessionId))
  };
}

function toTurnItem(value: unknown, index: number, sessionId: string): SessionTurnItem {
  const source = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const rawType = readString(source.type);
  const id = readString(source.id) ?? `item-${index + 1}`;

  switch (rawType) {
    case "userMessage":
      return {
        id,
        type: "user_message",
        ...(readString(source.clientId) ? { clientId: readString(source.clientId) } : {}),
        text: rewriteLocalAssetLinks(stripAmbientBrowserContext(readTextContent(source.content)), sessionId)
      };
    case "agentMessage":
      return {
        id,
        type: "agent_message",
        text: rewriteLocalAssetLinks(readString(source.text) ?? "", sessionId),
        phase: readString(source.phase),
        ...(Array.isArray(source.questions) ? { delivery: readString(source.delivery), questions: source.questions.flatMap(value => {
          const question = value as Record<string, unknown>;
          return question && typeof question.title === "string" ? [{ title: question.title, options: readArray(question.options).filter((option): option is string => typeof option === "string") }] : [];
        }) } : {})
      };
    case "fileChange":
      return {
        id,
        type: "file_change",
        status: readString(source.status),
        changes: readArray(source.changes).map(toFileChange)
      };
    case "contextCompaction":
      return { id, type: "context_compaction" };
    default:
      return { id, type: "unknown", rawType };
  }
}

function toFileChange(value: unknown): SessionFileChange {
  const source = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const kind = source.kind && typeof source.kind === "object" ? readString((source.kind as Record<string, unknown>).type) : null;
  return {
    path: readString(source.path) ?? "未知文件",
    kind,
    diff: readString(source.diff)
  };
}

function rewriteLocalAssetLinks(text: string, sessionId: string): string {
  return text.replace(/(!?\[[^\]]*\])\(([^)]+)\)/g, (match, label: string, href: string) => {
    const trimmedHref = href.trim();
    if (/^(https?:|data:|\/api\/)/i.test(trimmedHref)) return match;

    let localPath: string | null = null;
    if (trimmedHref.startsWith("file://")) {
      try {
        localPath = decodeURIComponent(new URL(trimmedHref).pathname);
      } catch {
        localPath = trimmedHref.slice("file://".length);
      }
    } else if (trimmedHref.startsWith("/") || trimmedHref.startsWith("sandbox:")) {
      localPath = trimmedHref.startsWith("sandbox:") ? trimmedHref.slice("sandbox:".length) : trimmedHref;
    }
    if (!localPath) return match;
    const downloadUrl = `/api/sessions/${encodeURIComponent(sessionId)}/files?path=${encodeURIComponent(localPath)}`;
    return `${label}(${downloadUrl})`;
  });
}

function remoteHistoryVersion(thread: Record<string, unknown>): string | null {
  const rawUpdatedAt = thread.updatedAt ?? thread.updated_at;
  const updatedAt = typeof rawUpdatedAt === "number" ? readUnixSeconds(rawUpdatedAt) : readString(rawUpdatedAt);
  const preview = readString(thread.preview) ?? readString(thread.name);
  const previewToken = preview ? Array.from(preview).slice(0, 80).join("") : "";
  const turns = Array.isArray(thread.turns) ? thread.turns.length : null;
  if (!updatedAt && !previewToken && turns === null) return null;
  return `remote:${updatedAt ?? ""}:${previewToken}:${turns ?? ""}`;
}

function readTextContent(value: unknown): string {
  return readArray(value)
    .map((item) => (item && typeof item === "object" ? readString((item as Record<string, unknown>).text) : null))
    .filter((text): text is string => text !== null)
    .join("\n\n");
}

function matchesSearch(session: SessionSummary, searchTerm: string): boolean {
  return [session.id, session.sessionId, session.title, session.defaultTitle, session.remarkTitle, session.summary, session.workspace]
    .filter((value): value is string => typeof value === "string" && value.length > 0)
    .some((value) => value.toLocaleLowerCase().includes(searchTerm));
}

function deduplicateSessions(sessions: SessionSummary[]): SessionSummary[] {
  const unique: SessionSummary[] = [];

  for (const session of sessions) {
    const duplicateIndex = unique.findIndex((existing) => sameSessionIdentity(existing, session));
    if (duplicateIndex === -1) {
      unique.push(session);
      continue;
    }

    if (sessionUpdatedAt(session) > sessionUpdatedAt(unique[duplicateIndex])) {
      unique[duplicateIndex] = session;
    }
  }

  return unique;
}

function sameSessionIdentity(left: SessionSummary, right: SessionSummary): boolean {
  // Forked threads intentionally share sessionId but must remain separate
  // topics in the Web list. Only collapse duplicate records for the exact
  // same thread, plus legacy records that expose only sessionId.
  return left.id === right.id
    || (left.id === left.sessionId && right.id === right.sessionId && left.sessionId === right.sessionId);
}

function sessionUpdatedAt(session: SessionSummary): number {
  const timestamp = Date.parse(session.updatedAt);
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function readArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function readNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function readError(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return sanitizeModelError(value);
  if (typeof value === "object" && "message" in value) {
    const message = readString((value as { message?: unknown }).message);
    return message ? sanitizeModelError(message) : null;
  }
  return sanitizeModelError(String(value));
}

function readUnixSeconds(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return new Date(0).toISOString();
  return new Date(value * 1000).toISOString();
}

function readNullableUnixSeconds(value: unknown): string | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return new Date(value * 1000).toISOString();
}

function readSource(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "type" in value) {
    return readString((value as { type?: unknown }).type);
  }
  return null;
}

function makeTitle(preview: string | null, id: string): string {
  if (!preview) return id;
  const compact = preview.replace(/\s+/g, " ").trim();
  return compact.length > 56 ? `${compact.slice(0, 56)}...` : compact;
}

function mapThreadStatus(value: unknown): SessionStatus {
  const flags = readArray(value && typeof value === "object" ? (value as Record<string, unknown>).activeFlags : null);
  if (flags.includes("waitingOnUserInput")) return "waiting_user";
  if (flags.includes("waitingOnApproval")) return "waiting_approval";
  const type = typeof value === "string" ? value : value && typeof value === "object" ? readString((value as { type?: unknown }).type) : null;

  switch (type) {
    case "running":
    case "active":
    case "inProgress":
    case "loaded":
      return "running";
    case "starting":
      return "starting";
    case "waiting_input":
    case "waitingInput":
      return "waiting_input";
    case "waiting_approval":
    case "waitingApproval":
      return "waiting_approval";
    case "waiting_user":
      return "waiting_user";
    case "failed":
    case "errored":
      return "failed";
    case "completed":
    case "exited":
      return "exited";
    case "notLoaded":
    case null:
    default:
      return "history";
  }
}

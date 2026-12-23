import { EventEmitter } from "node:events";
import { validateCodexCliVersion, type AppConfig } from "../config";
import { ModelDomainError } from "../modelErrors";
import { CodexAppServerClient, type CodexAppServerSnapshot } from "./CodexAppServerClient";
import { detectCodexVersion } from "./codexVersion";
import { RuntimeManager, type RuntimeReloadBlocker } from "./RuntimeManager";
import { DesktopQueueService } from "./DesktopQueueService";

export type RuntimeReloadTrigger = "manual" | "config_watcher";
export type ReconnectState = "idle" | "scheduled" | "reconnecting" | "ready" | "exhausted";

export type RuntimeConnectionSnapshot = {
  state: ReconnectState;
  attempt: number;
  maxAttempts: number;
  nextRetryAt: string | null;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastError: string | null;
};

export type RuntimeReloadSnapshot = {
  generation: number;
  reloadedAt: string | null;
  trigger: RuntimeReloadTrigger | null;
  reason: string | null;
  lastError: string | null;
};

export type RuntimeSnapshot = {
  codexCliVersion: string | null;
  codexVersionError: string | null;
  appServer: CodexAppServerSnapshot;
  runtimeReload: RuntimeReloadSnapshot;
  connection?: RuntimeConnectionSnapshot;
};

export type RuntimeReloadResult = {
  generation: number;
  reloadedAt: string;
  trigger: RuntimeReloadTrigger;
  reason: string | null;
  codexCliVersion: string | null;
  appServer: CodexAppServerSnapshot;
};

const RECONNECT_MAX_ATTEMPTS = 5;
const RECONNECT_BASE_DELAY_MS = 1_000;
const RECONNECT_MAX_DELAY_MS = 30_000;

export class AppRuntime extends EventEmitter {
  readonly appServer: CodexAppServerClient;
  readonly runtimeManager: RuntimeManager;
  private codexCliVersion: string | null = null;
  private codexVersionError: string | null = null;
  private runtimeReload: RuntimeReloadSnapshot = {
    generation: 0,
    reloadedAt: null,
    trigger: null,
    reason: null,
    lastError: null
  };
  private connection: RuntimeConnectionSnapshot = {
    state: "idle",
    attempt: 0,
    maxAttempts: RECONNECT_MAX_ATTEMPTS,
    nextRetryAt: null,
    lastAttemptAt: null,
    lastSuccessAt: null,
    lastFailureAt: null,
    lastError: null
  };
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectPromise: Promise<void> | null = null;
  private disposed = false;
  private reloading = false;

  constructor(private readonly config: AppConfig) {
    super();
    this.appServer = new CodexAppServerClient({
      codexCliPath: config.codexCliPath,
      transport: config.appServerTransport,
      sshAlias: config.sshAlias,
      sshHost: config.sshHost,
      sshPort: config.sshPort,
      sshUser: config.sshUser,
      sshAuthMethod: config.sshAuthMethod,
      sshPassword: config.sshPassword,
      sshPrivateKey: config.sshPrivateKey,
      sshPath: config.sshPath,
      sshPassPath: config.sshPassPath,
      remoteCodexCliPath: config.remoteCodexCliPath,
      threadUnloadDelaySecs: config.autoReleaseEnabled !== false ? 1 : undefined,
      modelProviderConfigFile: config.modelProviderFile
    });
    this.runtimeManager = new RuntimeManager(this.appServer, {
      historyDirectory: config.sessionsDir,
      autoRelease: config.autoReleaseEnabled !== false,
      desktopQueue: config.desktopQueueEnabled !== false
        ? new DesktopQueueService(this.appServer, `${config.metadataFile}.deliveries.json`) : undefined
    });
    this.appServer.on("error", (error: Error) => {
      this.recordConnectionFailure(error);
      this.scheduleReconnect();
      // Snapshot state carries the error for diagnostics. The listener prevents
      // EventEmitter from treating the connection loss as an unhandled error.
    });
    this.appServer.on("exit", ({ code, signal }: { code: number | null; signal: NodeJS.Signals | null }) => {
      if (this.disposed || this.reloading) return;
      const message = code === 0 || code === null
        ? `app-server exited unexpectedly${signal ? ` (${signal})` : ""}`
        : `app-server exited with code ${code}`;
      this.recordConnectionFailure(new Error(message));
      this.scheduleReconnect();
    });
    this.appServer.on("stderr", (text: string) => {
      console.error(`[codex app-server] ${text}`);
    });
  }

  async start(): Promise<void> {
    this.disposed = false;
    this.clearReconnectTimer();
    this.connection = { ...this.connection, state: "reconnecting", attempt: 0, nextRetryAt: null, lastError: null };
    try {
      await this.detectVersion();
      await this.appServer.start();
      this.markConnected();
    } catch (error) {
      this.recordConnectionFailure(error);
      this.scheduleReconnect();
      throw error;
    }
  }

  async stop(): Promise<void> {
    this.disposed = true;
    this.clearReconnectTimer();
    this.reconnectPromise = null;
    this.connection = { ...this.connection, state: "idle", nextRetryAt: null };
    this.runtimeManager.dispose();
    await this.appServer.stop();
  }

  async ensureReady(timeoutMs = 10_000): Promise<void> {
    if (this.appServer.getSnapshot().status === "ready" && this.appServer.getSnapshot().initialized) return;
    if (this.disposed) throw new Error("Codex app-server is stopped");
    this.clearReconnectTimer();
    const reconnect = this.reconnectPromise ?? this.reconnectNow();
    await withTimeout(reconnect, timeoutMs, "等待 Codex app-server 重连超时");
    if (this.appServer.getSnapshot().status !== "ready") {
      throw new Error(this.connection.lastError ?? "Codex app-server 未就绪");
    }
  }

  async checkConnection(timeoutMs = 5_000): Promise<{ ok: boolean; latencyMs: number | null; error: string | null }> {
    const startedAt = Date.now();
    try {
      await this.ensureReady(timeoutMs);
      await withTimeout(this.appServer.request("thread/list", {
        cursor: null, limit: 1, sortDirection: "desc", sortKey: "updated_at", archived: false, searchTerm: null
      }), timeoutMs, "Codex app-server 健康检查超时");
      return { ok: true, latencyMs: Date.now() - startedAt, error: null };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.recordConnectionFailure(error);
      return { ok: false, latencyMs: Date.now() - startedAt, error: message };
    }
  }

  async reloadAppServer(input: { trigger?: RuntimeReloadTrigger; reason?: string | null } = {}): Promise<RuntimeReloadResult> {
    const blockers = this.runtimeManager.prepareForAppServerReload();
    if (blockers.length > 0) {
      throw new RuntimeReloadBlockedError(blockers);
    }

    const trigger = input.trigger ?? "manual";
    const reason = input.reason?.trim() ? input.reason.trim().slice(0, 200) : null;
    this.reloading = true;
    this.clearReconnectTimer();
    try {
      await this.detectVersion();
      await this.appServer.stop();
      await this.appServer.start();
      this.runtimeManager.finishAppServerReload(true);
      this.markConnected();
      const reloadedAt = new Date().toISOString();
      this.runtimeReload = {
        generation: this.runtimeReload.generation + 1,
        reloadedAt,
        trigger,
        reason,
        lastError: null
      };
      return {
        generation: this.runtimeReload.generation,
        reloadedAt,
        trigger,
        reason,
        codexCliVersion: this.codexCliVersion,
        appServer: this.appServer.getSnapshot()
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.runtimeManager.finishAppServerReload(false, message);
      this.runtimeReload = {
        ...this.runtimeReload,
        lastError: message
      };
      this.recordConnectionFailure(error);
      this.scheduleReconnect();
      throw error;
    } finally {
      this.reloading = false;
    }
  }

  getSnapshot(): RuntimeSnapshot {
    const appServer = this.appServer.getSnapshot();
    // Version detection runs before the app-server process is spawned. Surface
    // that startup failure as part of the app-server snapshot instead of
    // leaving the UI with an unexplained "not ready"/"idle" state.
    const diagnosedAppServer = this.codexVersionError && appServer.status === "idle"
      ? { ...appServer, status: "failed" as const, lastError: this.codexVersionError }
      : appServer;
    return {
      codexCliVersion: this.codexCliVersion,
      codexVersionError: this.codexVersionError,
      appServer: diagnosedAppServer,
      runtimeReload: { ...this.runtimeReload },
      connection: { ...this.connection }
    };
  }

  private async reconnectNow(): Promise<void> {
    if (this.reconnectPromise) return this.reconnectPromise;
    this.reconnectPromise = (async () => {
      this.connection = {
        ...this.connection,
        state: "reconnecting",
        attempt: this.connection.attempt + 1,
        nextRetryAt: null,
        lastAttemptAt: new Date().toISOString()
      };
      try {
        await this.detectVersion();
        await this.appServer.start();
        this.markConnected();
        this.emit("reconnected");
      } catch (error) {
        this.recordConnectionFailure(error);
        throw error;
      } finally {
        this.reconnectPromise = null;
        if (this.appServer.getSnapshot().status !== "ready") this.scheduleReconnect();
      }
    })();
    return this.reconnectPromise;
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reloading || this.reconnectTimer || this.reconnectPromise) return;
    if (this.connection.attempt >= this.connection.maxAttempts) {
      this.connection = { ...this.connection, state: "exhausted", nextRetryAt: null };
      return;
    }
    const delay = Math.min(RECONNECT_MAX_DELAY_MS, RECONNECT_BASE_DELAY_MS * 2 ** Math.max(0, this.connection.attempt));
    const nextRetryAt = new Date(Date.now() + delay).toISOString();
    this.connection = { ...this.connection, state: "scheduled", nextRetryAt };
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.reconnectNow().catch(() => undefined);
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.connection = { ...this.connection, nextRetryAt: null };
  }

  private markConnected(): void {
    this.emit("hostOnline");
    this.connection = {
      ...this.connection,
      state: "ready",
      attempt: 0,
      nextRetryAt: null,
      lastSuccessAt: new Date().toISOString(),
      lastError: null
    };
  }

  private recordConnectionFailure(error: unknown): void {
    if (!this.disposed) this.emit("hostOffline");
    const message = error instanceof Error ? error.message : String(error);
    this.connection = {
      ...this.connection,
      state: this.connection.attempt >= this.connection.maxAttempts ? "exhausted" : "scheduled",
      lastFailureAt: new Date().toISOString(),
      lastError: message
    };
  }

  private async detectVersion() {
    try {
      const version = await detectCodexVersion(this.config.codexCliPath, {
        transport: this.config.appServerTransport,
        sshAlias: this.config.sshAlias,
        sshHost: this.config.sshHost,
        sshPort: this.config.sshPort,
        sshUser: this.config.sshUser,
        sshAuthMethod: this.config.sshAuthMethod,
        sshPassword: this.config.sshPassword,
        sshPrivateKey: this.config.sshPrivateKey,
        sshPath: this.config.sshPath,
        sshPassPath: this.config.sshPassPath,
        remoteCodexCliPath: this.config.remoteCodexCliPath
      });
      validateCodexCliVersion(version, this.config.expectedCodexCliVersion);
      this.codexCliVersion = version;
      this.codexVersionError = null;
    } catch (error) {
      this.codexCliVersion = null;
      this.codexVersionError = error instanceof Error ? error.message : String(error);
      throw error;
    }
  }
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
        timer.unref?.();
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export class RuntimeReloadBlockedError extends ModelDomainError {
  constructor(readonly blockers: RuntimeReloadBlocker[]) {
    super("RUNTIME_RELOAD_BLOCKED", "当前存在运行中会话，暂时不能刷新 Codex 运行时", 409, { blockers });
  }
}

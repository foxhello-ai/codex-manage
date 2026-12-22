import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { delimiter, dirname, isAbsolute } from "node:path";
import { createInterface, type Interface } from "node:readline";

export type JsonRpcId = number | string;

export type JsonRpcRequest = {
  id: JsonRpcId;
  method: string;
  params?: unknown;
};

export type JsonRpcNotification = {
  method: string;
  params?: unknown;
};

export type JsonRpcResponse<T = unknown> = {
  id: JsonRpcId;
  result?: T;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
};

export type AppServerStatus = "idle" | "starting" | "ready" | "failed" | "exited";

export type CodexAppServerSnapshot = {
  status: AppServerStatus;
  pid: number | null;
  transport?: "local" | "ssh";
  target?: string | null;
  lastError: string | null;
  initialized: boolean;
  lastConnectedAt?: string | null;
  lastDisconnectedAt?: string | null;
  lastSuccessfulRequestAt?: string | null;
  lastRequestLatencyMs?: number | null;
  lastRequestMethod?: string | null;
  requestCount?: number;
  failedRequestCount?: number;
};

type PendingRequest = {
  method: string;
  startedAt: number;
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timeout: NodeJS.Timeout;
};

export type CodexAppServerClientOptions = {
  codexCliPath: string;
  transport?: "local" | "ssh";
  sshAlias?: string;
  sshPath?: string;
  remoteCodexCliPath?: string;
  spawnProcess?: typeof spawn;
  requestTimeoutMs?: number;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  threadUnloadDelaySecs?: number;
};

export class CodexAppServerClient extends EventEmitter {
  private readonly codexCliPath: string;
  private readonly transport: "local" | "ssh";
  private readonly sshAlias: string | null;
  private readonly sshPath: string;
  private readonly remoteCodexCliPath: string;
  private readonly spawnProcess: typeof spawn;
  private readonly requestTimeoutMs: number;
  private readonly platform: NodeJS.Platform;
  private readonly env: NodeJS.ProcessEnv;
  private readonly threadUnloadDelaySecs?: number;
  private process: ChildProcessWithoutNullStreams | null = null;
  private stdoutLines: Interface | null = null;
  private nextRequestId = 1;
  private pending = new Map<JsonRpcId, PendingRequest>();
  private status: AppServerStatus = "idle";
  private lastError: string | null = null;
  private initialized = false;
  private lastConnectedAt: string | null = null;
  private lastDisconnectedAt: string | null = null;
  private lastSuccessfulRequestAt: string | null = null;
  private lastRequestLatencyMs: number | null = null;
  private lastRequestMethod: string | null = null;
  private requestCount = 0;
  private failedRequestCount = 0;

  constructor(options: CodexAppServerClientOptions) {
    super();
    this.codexCliPath = options.codexCliPath;
    this.transport = options.transport ?? "local";
    this.sshAlias = options.sshAlias?.trim() || null;
    this.sshPath = options.sshPath?.trim() || "ssh";
    this.remoteCodexCliPath = options.remoteCodexCliPath?.trim() || "codex";
    if (this.transport === "ssh" && !this.sshAlias) {
      throw new Error("SSH app-server transport requires sshAlias");
    }
    this.spawnProcess = options.spawnProcess ?? spawn;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 60000;
    this.platform = options.platform ?? process.platform;
    this.env = options.env ?? process.env;
    this.threadUnloadDelaySecs = options.threadUnloadDelaySecs;
  }

  getSnapshot(): CodexAppServerSnapshot {
    return {
      status: this.status,
      pid: this.process?.pid ?? null,
      transport: this.transport,
      target: this.transport === "ssh" ? this.sshAlias : null,
      lastError: this.lastError,
      initialized: this.initialized,
      lastConnectedAt: this.lastConnectedAt,
      lastDisconnectedAt: this.lastDisconnectedAt,
      lastSuccessfulRequestAt: this.lastSuccessfulRequestAt,
      lastRequestLatencyMs: this.lastRequestLatencyMs,
      lastRequestMethod: this.lastRequestMethod,
      requestCount: this.requestCount,
      failedRequestCount: this.failedRequestCount
    };
  }

  async start(): Promise<void> {
    if (this.status === "ready" || this.status === "starting") return;

    this.status = "starting";
    this.lastError = null;
    this.initialized = false;

    let child: ChildProcessWithoutNullStreams;
    try {
      const remoteArgs = [this.remoteCodexCliPath, "app-server"];
      if (this.threadUnloadDelaySecs !== undefined) remoteArgs.push("-c", `thread_unload_delay_secs=${this.threadUnloadDelaySecs}`);
      const command = this.transport === "ssh" ? this.sshPath : this.codexCliPath;
      const args = this.transport === "ssh"
        ? ["-T", "-o", "BatchMode=yes", "-o", "ClearAllForwardings=yes", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=30", "-o", "ServerAliveCountMax=3", this.sshAlias!, ...remoteArgs]
        : remoteArgs.slice(1);
      child = this.spawnProcess(command, args, {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        shell: this.transport === "local" && this.platform === "win32" && this.codexCliPath.toLowerCase().endsWith(".cmd"),
        env: this.transport === "local" ? this.injectCodexDirectoryIntoPath() : this.env
      });
      this.process = child;
    } catch (error) {
      this.fail(error);
      throw this.toError(error);
    }

    child.stderr.on("data", (chunk) => {
      const text = String(chunk).trim();
      if (text) this.emit("stderr", text);
    });

    child.on("error", (error) => {
      if (this.process !== child) return;
      this.fail(error);
    });

    child.on("exit", (code, signal) => {
      if (this.process !== child) return;
      this.status = this.status === "failed" ? "failed" : "exited";
      this.initialized = false;
      this.lastDisconnectedAt = new Date().toISOString();
      this.lastError = code === 0 || code === null ? "app-server exited unexpectedly" : `app-server exited with code ${code}`;
      this.rejectAll(new Error(this.lastError ?? `app-server exited: ${signal ?? "unknown"}`));
      this.emit("exit", { code, signal });
    });

    this.stdoutLines = createInterface({
      input: child.stdout
    });
    this.stdoutLines.on("line", (line) => {
      if (this.process === child) this.handleLine(line);
    });

    await this.initialize();
    this.status = "ready";
    this.initialized = true;
    this.lastConnectedAt = new Date().toISOString();
  }

  async stop(): Promise<void> {
    this.stdoutLines?.close();
    this.stdoutLines = null;

    const child = this.process;
    if (!child) {
      this.initialized = false;
      this.status = "exited";
      return;
    }
    this.process = null;
    this.rejectAll(new Error("app-server stopped"));
    this.initialized = false;
    this.status = "exited";

    if (!child.killed) await this.terminate(child);
  }

  async initialize(): Promise<unknown> {
    const result = await this.request("initialize", {
      clientInfo: {
        name: "codex_manage",
        title: "Codex Manage",
        version: "1.0.0"
      },
      capabilities: {
        experimentalApi: true
      }
    });

    this.notify("initialized", {});
    return result;
  }

  request<T = unknown>(method: string, params?: unknown): Promise<T> {
    if (!this.process || !this.process.stdin.writable) {
      this.failedRequestCount += 1;
      return Promise.reject(new Error("codex app-server is not running"));
    }

    const id = this.nextRequestId++;
    const startedAt = Date.now();
    this.requestCount += 1;
    const message: JsonRpcRequest = { id, method, params };

    return new Promise<T>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        this.failedRequestCount += 1;
        reject(new Error(`codex app-server request timed out: ${method}`));
      }, this.requestTimeoutMs);

      this.pending.set(id, {
        method,
        startedAt,
        resolve: (value) => resolve(value as T),
        reject,
        timeout
      });

      this.process?.stdin.write(`${JSON.stringify(message)}\n`, (error) => {
        if (!error) return;
        const pending = this.pending.get(id);
        if (pending) {
          clearTimeout(pending.timeout);
          this.pending.delete(id);
        }
        this.failedRequestCount += 1;
        reject(error);
      });
    });
  }

  notify(method: string, params?: unknown): void {
    if (!this.process || !this.process.stdin.writable) {
      throw new Error("codex app-server is not running");
    }

    const message: JsonRpcNotification = { method, params };
    this.process.stdin.write(`${JSON.stringify(message)}\n`);
  }

  respondToServerRequest(id: JsonRpcId, result: unknown): void {
    if (!this.process || !this.process.stdin.writable) {
      throw new Error("codex app-server is not running");
    }

    this.process.stdin.write(`${JSON.stringify({ id, result })}\n`);
  }

  rejectServerRequest(id: JsonRpcId, message: string): void {
    if (!this.process || !this.process.stdin.writable) throw new Error("codex app-server is not running");
    this.process.stdin.write(`${JSON.stringify({ id, error: { code: -32601, message } })}\n`);
  }

  private handleLine(line: string) {
    let message: unknown;

    try {
      message = JSON.parse(line) as unknown;
    } catch {
      this.emit("protocolError", new Error("app-server emitted non-JSON output"));
      return;
    }

    if (!message || typeof message !== "object") return;

    const maybeResponse = message as Partial<JsonRpcResponse>;
    if ((typeof maybeResponse.id === "number" || typeof maybeResponse.id === "string") && ("result" in maybeResponse || "error" in maybeResponse)) {
      this.handleResponse(maybeResponse as JsonRpcResponse);
      return;
    }

    const maybeRequest = message as Partial<JsonRpcRequest>;
    if ((typeof maybeRequest.id === "number" || typeof maybeRequest.id === "string") && typeof maybeRequest.method === "string") {
      this.emit("serverRequest", maybeRequest);
      return;
    }

    const maybeNotification = message as Partial<JsonRpcNotification>;
    if (typeof maybeNotification.method === "string") {
      this.emit("notification", maybeNotification);
    }
  }

  private handleResponse(response: JsonRpcResponse) {
    const pending = this.pending.get(response.id);
    if (!pending) return;

    this.pending.delete(response.id);
    clearTimeout(pending.timeout);

    if (response.error) {
      this.failedRequestCount += 1;
      pending.reject(new Error(response.error.message));
      return;
    }

    this.lastSuccessfulRequestAt = new Date().toISOString();
    this.lastRequestLatencyMs = Math.max(0, Date.now() - pending.startedAt);
    this.lastRequestMethod = pending.method;
    pending.resolve(response.result);
  }

  private fail(error: unknown) {
    const normalized = this.toError(error);
    this.status = "failed";
    this.lastError = normalized.message;
    this.initialized = false;
    this.rejectAll(normalized);
    this.emit("error", normalized);
  }

  private rejectAll(error: Error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(error);
    }
    this.pending.clear();
  }

  private terminate(child: ChildProcessWithoutNullStreams): Promise<void> {
    return new Promise((resolve) => {
      const exitCode = (child as { exitCode?: number | null }).exitCode;
      const signalCode = (child as { signalCode?: NodeJS.Signals | null }).signalCode;
      if (exitCode !== undefined && exitCode !== null) {
        resolve();
        return;
      }
      if (signalCode !== undefined && signalCode !== null) {
        resolve();
        return;
      }

      const timer = setTimeout(resolve, 3000);
      timer.unref?.();
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      child.kill("SIGTERM");
    });
  }

  private toError(error: unknown): Error {
    return error instanceof Error ? error : new Error(String(error));
  }

  private injectCodexDirectoryIntoPath(): NodeJS.ProcessEnv {
    if (!isAbsolute(this.codexCliPath) && !this.codexCliPath.includes("/") && !this.codexCliPath.includes("\\")) {
      return { ...this.env };
    }
    const pathKey = Object.keys(this.env).find((key) => key.toLowerCase() === "path") ?? "PATH";
    const currentPath = this.env[pathKey] ?? "";
    const executableDirectory = dirname(this.codexCliPath);
    const separator = this.platform === "win32" ? ";" : delimiter;
    const entries = currentPath.split(separator).filter(Boolean);
    const nextPath = [executableDirectory, ...entries.filter((entry) => entry !== executableDirectory)].join(separator);
    return { ...this.env, [pathKey]: nextPath };
  }
}

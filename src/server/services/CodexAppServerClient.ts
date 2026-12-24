import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { delimiter, dirname, isAbsolute, join, basename } from "node:path";
import { homedir, tmpdir } from "node:os";
import { chmod, mkdir, readFile, writeFile, copyFile, symlink, mkdtemp, unlink, rm } from "node:fs/promises";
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
  sshHost?: string;
  sshPort?: number;
  sshUser?: string;
  sshAuthMethod?: "config" | "password" | "private_key";
  sshPassword?: string;
  sshPrivateKey?: string;
  sshPath?: string;
  sshPassPath?: string;
  remoteCodexCliPath?: string;
  spawnProcess?: typeof spawn;
  requestTimeoutMs?: number;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  threadUnloadDelaySecs?: number;
  modelProviderConfigFile?: string;
};

export class CodexAppServerClient extends EventEmitter {
  private readonly codexCliPath: string;
  private readonly transport: "local" | "ssh";
  private readonly sshAlias: string | null;
  private readonly sshHost: string | null;
  private readonly sshPort: number | null;
  private readonly sshUser: string | null;
  private readonly sshAuthMethod: "config" | "password" | "private_key";
  private readonly sshPassword: string | null;
  private readonly sshPrivateKey: string | null;
  private readonly sshPath: string;
  private readonly sshPassPath: string;
  private readonly remoteCodexCliPath: string;
  private sshCredentialDir: string | null = null;
  private sshIdentityFile: string | null = null;
  private readonly spawnProcess: typeof spawn;
  private readonly requestTimeoutMs: number;
  private readonly platform: NodeJS.Platform;
  private readonly env: NodeJS.ProcessEnv;
  private readonly threadUnloadDelaySecs?: number;
  private readonly modelProviderConfigFile?: string;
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
    this.sshHost = options.sshHost?.trim() || null;
    this.sshPort = options.sshPort ?? null;
    this.sshUser = options.sshUser?.trim() || null;
    this.sshAuthMethod = options.sshAuthMethod ?? (options.sshPrivateKey ? "private_key" : options.sshPassword ? "password" : "config");
    this.sshPassword = options.sshPassword ?? null;
    this.sshPrivateKey = options.sshPrivateKey ?? null;
    this.sshPath = options.sshPath?.trim() || "ssh";
    this.sshPassPath = options.sshPassPath?.trim() || "sshpass";
    this.remoteCodexCliPath = options.remoteCodexCliPath?.trim() || "codex";
    if (this.transport === "ssh" && !this.sshAlias && !this.sshHost) {
      throw new Error("SSH app-server transport requires sshAlias or sshHost");
    }
    if (this.sshAuthMethod === "password" && !this.sshPassword) throw new Error("SSH password authentication requires sshPassword");
    if (this.sshAuthMethod === "private_key" && !this.sshPrivateKey) throw new Error("SSH key authentication requires sshPrivateKey");
    this.spawnProcess = options.spawnProcess ?? spawn;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 60000;
    this.platform = options.platform ?? process.platform;
    this.env = options.env ?? process.env;
    this.threadUnloadDelaySecs = options.threadUnloadDelaySecs;
    this.modelProviderConfigFile = options.modelProviderConfigFile;
  }

  getSnapshot(): CodexAppServerSnapshot {
    return {
      status: this.status,
      pid: this.process?.pid ?? null,
      transport: this.transport,
      target: this.transport === "ssh" ? (this.sshAlias ?? `${this.sshUser ? `${this.sshUser}@` : ""}${this.sshHost}`) : null,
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
      const providerHome = this.transport === "local" ? await this.prepareProviderHome() : null;
      const remoteArgs = [this.remoteCodexCliPath, "app-server"];
      if (this.threadUnloadDelaySecs !== undefined) remoteArgs.push("-c", `thread_unload_delay_secs=${this.threadUnloadDelaySecs}`);
      const identityFile = this.transport === "ssh" && this.sshAuthMethod === "private_key" ? await this.prepareSshIdentityFile() : null;
      const target = this.transport === "ssh" ? (this.sshAlias ?? `${this.sshUser ? `${this.sshUser}@` : ""}${this.sshHost}`) : null;
      const sshArgs = this.transport === "ssh" ? [
        "-T",
        ...(this.sshAuthMethod !== "password" ? ["-o", "BatchMode=yes"] : ["-o", "PreferredAuthentications=password", "-o", "PubkeyAuthentication=no"]),
        "-o", "ClearAllForwardings=yes", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=30", "-o", "ServerAliveCountMax=3",
        ...(this.sshPort ? ["-p", String(this.sshPort)] : []),
        ...(identityFile ? ["-i", identityFile] : []),
        target!, ...remoteArgs
      ] : [];
      const command = this.transport === "ssh" && this.sshAuthMethod === "password" ? this.sshPassPath : this.transport === "ssh" ? this.sshPath : this.codexCliPath;
      const args = this.transport === "ssh" && this.sshAuthMethod === "password" ? ["-e", this.sshPath, ...sshArgs] : this.transport === "ssh" ? sshArgs : remoteArgs.slice(1);
      const childEnv = this.transport === "local" ? this.injectCodexDirectoryIntoPath() : { ...this.env };
      if (this.transport === "ssh" && this.sshPassword) childEnv.SSHPASS = this.sshPassword;
      if (providerHome) childEnv.CODEX_HOME = providerHome;
      child = this.spawnProcess(command, args, {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        shell: this.transport === "local" && this.platform === "win32" && this.codexCliPath.toLowerCase().endsWith(".cmd"),
        env: childEnv
      });
      this.process = child;
    } catch (error) {
      await this.cleanupSshIdentityFile();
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
      void this.cleanupSshIdentityFile();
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

  /**
   * Queue a message through the native CLI entry point.  This is intentionally
   * separate from the app-server JSON-RPC channel: a ChatGPT/Codex desktop
   * session owns its writer, while `codex queue` is the supported external
   * hand-off into that writer.
   */
  async queueMessage(threadId: string, message: string): Promise<{ queueId: string | null; output: string }> {
    const identityFile = this.transport === "ssh" && this.sshAuthMethod === "private_key"
      ? await this.prepareSshIdentityFile()
      : null;
    try {
      const target = this.transport === "ssh"
        ? (this.sshAlias ?? `${this.sshUser ? `${this.sshUser}@` : ""}${this.sshHost}`)
        : null;
      const remoteCommand = [
        this.remoteCodexCliPath,
        "queue",
        "--thread",
        shellQuote(threadId),
        "--message",
        shellQuote(message)
      ].join(" ");
      const sshArgs = this.transport === "ssh" ? [
        "-T",
        ...(this.sshAuthMethod !== "password" ? ["-o", "BatchMode=yes"] : ["-o", "PreferredAuthentications=password", "-o", "PubkeyAuthentication=no"]),
        "-o", "ClearAllForwardings=yes",
        "-o", "ConnectTimeout=10",
        ...(this.sshPort ? ["-p", String(this.sshPort)] : []),
        ...(identityFile ? ["-i", identityFile] : []),
        target!,
        remoteCommand
      ] : [];
      const command = this.transport === "ssh" && this.sshAuthMethod === "password"
        ? this.sshPassPath
        : this.transport === "ssh"
          ? this.sshPath
          : this.codexCliPath;
      const args = this.transport === "ssh" && this.sshAuthMethod === "password"
        ? ["-e", this.sshPath, ...sshArgs]
        : this.transport === "ssh"
          ? sshArgs
          : ["queue", "--thread", threadId, "--message", message];
      const childEnv = { ...this.env, ...(this.transport === "local" ? this.injectCodexDirectoryIntoPath() : {}) };
      if (this.transport === "ssh" && this.sshPassword) childEnv.SSHPASS = this.sshPassword;
      const child = this.spawnProcess(command, args, {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        shell: this.transport === "local" && this.platform === "win32" && this.codexCliPath.toLowerCase().endsWith(".cmd"),
        env: childEnv
      });
      const stdout: string[] = [];
      const stderr: string[] = [];
      child.stdout.on("data", chunk => stdout.push(String(chunk)));
      child.stderr.on("data", chunk => stderr.push(String(chunk)));
      const output = await new Promise<string>((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", (code, signal) => {
          const text = [...stdout, ...stderr].join("").trim();
          if (code === 0) resolve(text);
          else reject(new Error(text || `codex queue exited with ${code ?? signal ?? "unknown"}`));
        });
      });
      const queueId = output.match(/Queued message\s+([A-Za-z0-9-]+)\s+for thread/i)?.[1] ?? null;
      return { queueId, output };
    } finally {
      await this.cleanupSshIdentityFile();
    }
  }

  async stop(): Promise<void> {
    this.stdoutLines?.close();
    this.stdoutLines = null;

    const child = this.process;
    if (!child) {
      this.initialized = false;
      this.status = "exited";
      await this.cleanupSshIdentityFile();
      return;
    }
    this.process = null;
    this.rejectAll(new Error("app-server stopped"));
    this.initialized = false;
    this.status = "exited";

    if (!child.killed) await this.terminate(child);
    await this.cleanupSshIdentityFile();
  }

  private async prepareSshIdentityFile(): Promise<string> {
    if (!this.sshPrivateKey) throw new Error("SSH key authentication requires sshPrivateKey");
    this.sshCredentialDir = await mkdtemp(join(tmpdir(), "codex-manage-ssh-"));
    this.sshIdentityFile = join(this.sshCredentialDir, "identity");
    await writeFile(this.sshIdentityFile, this.sshPrivateKey.endsWith("\n") ? this.sshPrivateKey : `${this.sshPrivateKey}\n`, { mode: 0o600 });
    await chmod(this.sshIdentityFile, 0o600);
    return this.sshIdentityFile;
  }

  private async cleanupSshIdentityFile(): Promise<void> {
    const identityFile = this.sshIdentityFile;
    const credentialDir = this.sshCredentialDir;
    this.sshIdentityFile = null;
    this.sshCredentialDir = null;
    if (identityFile) await unlink(identityFile).catch(() => undefined);
    if (credentialDir) await rm(credentialDir, { recursive: true, force: true }).catch(() => undefined);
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

  private async prepareProviderHome(): Promise<string | null> {
    if (!this.modelProviderConfigFile) return null;
    let raw: string;
    try { raw = await readFile(this.modelProviderConfigFile, "utf8"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
    const parsed = JSON.parse(raw) as { providers?: Array<{ id: string; name: string; baseUrl: string; apiKey: string; wireApi: string }> };
    const providers = Array.isArray(parsed.providers) ? parsed.providers : [];
    if (!providers.length) return null;
    const runtimeHome = join(tmpdir(), "codex-manage", basename(this.modelProviderConfigFile).replace(/[^a-zA-Z0-9._-]/g, "_"));
    await mkdir(runtimeHome, { recursive: true, mode: 0o700 });
    const sourceHome = this.env.CODEX_HOME?.trim() || join(homedir(), ".codex");
    const sourceConfig = join(sourceHome, "config.toml");
    const destinationConfig = join(runtimeHome, "config.toml");
    let config = "";
    try { config = await readFile(sourceConfig, "utf8"); } catch { /* New isolated home is valid. */ }
    const managed = providers.map((provider) => `\n[model_providers.${provider.id}]\nname = ${tomlString(provider.name)}\nwire_api = ${tomlString(provider.wireApi === "chat_completions" ? "chat_completions" : "responses")}\nrequires_openai_auth = false\nbase_url = ${tomlString(provider.baseUrl)}\nexperimental_bearer_token = ${tomlString(provider.apiKey)}\n`).join("\n");
    await writeFile(destinationConfig, `${config}\n${managed}`, { encoding: "utf8", mode: 0o600 });
    await chmod(destinationConfig, 0o600);
    try { await copyFile(join(sourceHome, "auth.json"), join(runtimeHome, "auth.json")); } catch { /* Custom providers do not require auth.json. */ }
    for (const directory of ["sessions", "archived_sessions"]) {
      const target = join(runtimeHome, directory);
      try { await symlink(join(sourceHome, directory), target, "dir"); } catch { /* Existing link or a config-managed path is fine. */ }
    }
    return runtimeHome;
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

function tomlString(value: string): string { return JSON.stringify(value); }


function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\"'\"'")}'`;
}

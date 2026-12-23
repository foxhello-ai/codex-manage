import type { DesktopQuestionService } from "./DesktopQuestionService";
import { mkdir, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { AppConfig, AppHostConfig } from "../config";
import { AppRuntime } from "./AppRuntime";
import { JsonlSessionParser } from "./JsonlSessionParser";
import { ModelCatalogService } from "./ModelCatalogService";
import { SessionMetadataStore } from "./SessionMetadataStore";
import { SessionModelService } from "./SessionModelService";
import { SessionService } from "./SessionService";
import { TaskStore } from "./TaskStore";
import { ModelProviderStore } from "./ModelProviderStore";
import { listSshConfigEntries, type SshConfigResult } from "./SshConfigService";
import { detectCodexVersion } from "./codexVersion";

export type HostRuntimeContext = {
  host: AppHostConfig;
  config: AppConfig;
  runtime: AppRuntime;
  metadataStore: SessionMetadataStore;
  jsonlSessionParser?: JsonlSessionParser;
  modelCatalog: ModelCatalogService;
  sessionService: SessionService;
  sessionModelService: SessionModelService;
  taskStore: TaskStore;
  modelProviderStore: ModelProviderStore;
};

export type CreateHostInput = {
  name: string;
  sshAlias?: string;
  sshHost?: string;
  sshPort?: number;
  sshUser?: string;
  sshAuthMethod?: "config" | "password" | "private_key";
  sshPassword?: string;
  sshPrivateKey?: string;
  remoteCodexCliPath?: string;
};

export type SshConnectionInput = Omit<CreateHostInput, "name">;

export type HostConnectionTestResult = {
  ok: boolean;
  sshAlias: string | null;
  target?: string;
  remoteCodexCliPath: string;
  latencyMs: number;
  output: string | null;
  error: string | null;
};

export type HostRuntimeSnapshot = {
  id: string;
  name: string;
  transport: AppHostConfig["transport"];
  sshAlias: string | null;
  sshHost: string | null;
  sshPort: number | null;
  sshUser: string | null;
  sshAuthMethod: "config" | "password" | "private_key" | null;
  codexCliPath: string;
  codexCliVersion: string | null;
  codexVersionError: string | null;
  appServer: ReturnType<AppRuntime["getSnapshot"]>["appServer"];
  connection?: ReturnType<AppRuntime["getSnapshot"]>["connection"];
};

export class HostRuntimeRegistry {
  private readonly contexts = new Map<string, HostRuntimeContext>();
  private readonly defaultHostId: string;
  private readonly hosts: AppHostConfig[];
  private managedHosts: AppHostConfig[];
  private readonly hostStoreFile: string;

  constructor(private readonly baseConfig: AppConfig, private readonly desktopQuestions?: DesktopQuestionService) {
    const configuredHosts = baseConfig.hosts?.length ? baseConfig.hosts : [legacyHost(baseConfig)];
    this.hostStoreFile = baseConfig.hostStoreFile ?? `${baseConfig.metadataFile}.hosts.json`;
    this.managedHosts = readManagedHosts(this.hostStoreFile, configuredHosts);
    this.hosts = [...configuredHosts, ...this.managedHosts];
    this.defaultHostId = baseConfig.defaultHostId ?? this.hosts[0].id;
    for (const host of this.hosts) {
      this.contexts.set(host.id, this.createContext(host));
    }
  }

  getDefault(): HostRuntimeContext {
    const context = this.contexts.get(this.defaultHostId);
    if (!context) throw new Error(`Default host ${this.defaultHostId} is not configured`);
    return context;
  }

  get(hostId: string): HostRuntimeContext | null {
    return this.contexts.get(hostId) ?? null;
  }

  list(): HostRuntimeContext[] {
    return [...this.contexts.values()];
  }

  async addHost(input: CreateHostInput): Promise<HostRuntimeSnapshot> {
    const name = input.name.trim();
    const sshAlias = input.sshAlias?.trim() || undefined;
    const sshHost = input.sshHost?.trim() || undefined;
    const sshPort = input.sshPort ?? (sshAlias ? undefined : 22);
    const sshUser = input.sshUser?.trim() || undefined;
    const sshPassword = input.sshPassword?.trim() || undefined;
    const sshPrivateKey = input.sshPrivateKey?.trim() || undefined;
    const sshAuthMethod = input.sshAuthMethod ?? (sshPrivateKey ? "private_key" : sshPassword ? "password" : "config");
    const remoteCodexCliPath = input.remoteCodexCliPath?.trim() || this.baseConfig.remoteCodexCliPath || "codex";
    if (!name || (!sshAlias && !sshHost)) throw new Error("主机名称和 SSH alias 或主机地址不能为空");
    validateSshInputs({ sshAlias, sshHost, sshPort, sshUser, sshAuthMethod, sshPassword, sshPrivateKey, remoteCodexCliPath });
    if (sshAlias && this.hosts.some((host) => host.sshAlias === sshAlias)) throw new Error("SSH alias 已经配置");
    if (sshHost && this.hosts.some((host) => host.sshHost === sshHost && host.sshPort === sshPort && host.sshUser === sshUser)) throw new Error("SSH 主机已经配置");

    const baseId = safeHostId(name).replace(/^_+|_+$/g, "") || safeHostId(sshAlias ?? sshHost ?? "remote") || "remote";
    let id = baseId;
    while (this.hosts.some((host) => host.id === id)) id = `${baseId}-${randomUUID().slice(0, 6)}`;
    const host: AppHostConfig = {
      id,
      name,
      transport: "ssh",
      codexCliPath: remoteCodexCliPath,
      sshAlias,
      sshHost,
      sshPort,
      sshUser,
      sshAuthMethod,
      sshPassword,
      sshPrivateKey,
      sshPath: this.baseConfig.sshPath ?? "ssh",
      sshPassPath: this.baseConfig.sshPassPath ?? "sshpass",
      remoteCodexCliPath,
      expectedCodexCliVersion: this.baseConfig.expectedCodexCliVersion
    };
    const context = this.createContext(host);
    this.hosts.push(host);
    this.managedHosts.push(host);
    this.contexts.set(host.id, context);
    try {
      await this.persistManagedHosts();
    } catch (error) {
      this.contexts.delete(host.id);
      this.hosts.pop();
      this.managedHosts.pop();
      await context.runtime.stop().catch(() => undefined);
      throw error;
    }
    // An offline host should still be addable; diagnostics and reconnect expose the failure.
    await context.runtime.start().catch(() => undefined);
    return this.snapshot(context);
  }

  snapshots(): HostRuntimeSnapshot[] {
    return this.list().map((context) => this.snapshot(context));
  }

  listSshConfig(): Promise<SshConfigResult> {
    return listSshConfigEntries();
  }

  async testConnection(input: SshConnectionInput): Promise<HostConnectionTestResult> {
    const sshAlias = input.sshAlias?.trim() || null;
    const sshHost = input.sshHost?.trim() || undefined;
    const sshPort = input.sshPort ?? (sshAlias ? undefined : 22);
    const sshUser = input.sshUser?.trim() || undefined;
    const sshPassword = input.sshPassword?.trim() || undefined;
    const sshPrivateKey = input.sshPrivateKey?.trim() || undefined;
    const sshAuthMethod = input.sshAuthMethod ?? (sshPrivateKey ? "private_key" : sshPassword ? "password" : "config");
    const remoteCodexCliPath = input.remoteCodexCliPath?.trim() || this.baseConfig.remoteCodexCliPath || "codex";
    validateSshInputs({ sshAlias, sshHost, sshPort, sshUser, sshAuthMethod, sshPassword, sshPrivateKey, remoteCodexCliPath });
    const target = sshAlias ?? `${sshUser ? `${sshUser}@` : ""}${sshHost}`;
    const startedAt = Date.now();
    try {
      const output = await detectCodexVersion(this.baseConfig.codexCliPath, {
        transport: "ssh", sshAlias: sshAlias ?? undefined, sshHost, sshPort, sshUser, sshAuthMethod,
        sshPassword, sshPrivateKey, sshPath: this.baseConfig.sshPath, sshPassPath: this.baseConfig.sshPassPath,
        remoteCodexCliPath
      });
      return { ok: true, sshAlias, target, remoteCodexCliPath, latencyMs: Date.now() - startedAt, output: output || null, error: null };
    } catch (error) {
      return { ok: false, sshAlias, target, remoteCodexCliPath, latencyMs: Date.now() - startedAt, output: null, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async testHost(hostId: string): Promise<HostConnectionTestResult> {
    const context = this.get(hostId);
    if (!context) throw new Error("主机不存在");
    if (context.host.transport === "ssh") {
      return this.testConnection({
        sshAlias: context.host.sshAlias,
        sshHost: context.host.sshHost,
        sshPort: context.host.sshPort,
        sshUser: context.host.sshUser,
        sshAuthMethod: context.host.sshAuthMethod,
        sshPassword: context.host.sshPassword,
        sshPrivateKey: context.host.sshPrivateKey,
        remoteCodexCliPath: context.host.remoteCodexCliPath
      });
    }

    // The local host has no SSH hop. Reuse the app-server health check so the
    // same button is useful for every configured host while keeping the test
    // response shape stable for the UI.
    const result = await context.runtime.checkConnection();
    return {
      ok: result.ok,
      sshAlias: "local",
      remoteCodexCliPath: context.host.codexCliPath,
      latencyMs: result.latencyMs ?? 0,
      output: result.ok ? "本地 Codex app-server 连接可用" : null,
      error: result.error
    };
  }

  private snapshot({ host, runtime }: HostRuntimeContext): HostRuntimeSnapshot {
    const snapshot = runtime.getSnapshot();
    return {
      id: host.id,
      name: host.name,
      transport: host.transport,
      sshAlias: host.sshAlias ?? null,
      sshHost: host.sshHost ?? null,
      sshPort: host.sshPort ?? null,
      sshUser: host.sshUser ?? null,
      sshAuthMethod: host.sshAuthMethod ?? null,
      codexCliPath: host.codexCliPath,
      codexCliVersion: snapshot.codexCliVersion,
      codexVersionError: snapshot.codexVersionError,
      appServer: snapshot.appServer,
      connection: snapshot.connection
    };
  }

  async startAll(): Promise<void> {
    // Even if the default SSH target is down, keep diagnostics and other hosts available.
    await Promise.all(this.list().map(async ({ host, runtime }) => {
      try { await runtime.start(); }
      catch (error) { console.error(`[codex host:${host.id}] startup failed`, error); }
    }));
  }

  async stopAll(): Promise<void> {
    await Promise.all(this.list().map((context) => context.runtime.stop().catch((error) => {
      console.error(`[codex host:${context.host.id}] shutdown failed`, error);
    })));
  }

  private async persistManagedHosts(): Promise<void> {
    await mkdir(dirname(this.hostStoreFile), { recursive: true });
    await writeFile(this.hostStoreFile, JSON.stringify(this.managedHosts, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  }

  private createContext(host: AppHostConfig): HostRuntimeContext {
    const metadataFile = host.metadataFile
      ?? (host.id === this.defaultHostId
        ? this.baseConfig.metadataFile
        : `${this.baseConfig.metadataFile}.${safeHostId(host.id)}`);
    const config: AppConfig = {
      ...this.baseConfig,
      codexCliPath: host.codexCliPath,
      appServerTransport: host.transport,
      sshAlias: host.sshAlias,
      sshHost: host.sshHost,
      sshPort: host.sshPort,
      sshUser: host.sshUser,
      sshAuthMethod: host.sshAuthMethod,
      sshPassword: host.sshPassword,
      sshPrivateKey: host.sshPrivateKey,
      sshPath: host.sshPath,
      sshPassPath: host.sshPassPath,
      remoteCodexCliPath: host.remoteCodexCliPath,
      expectedCodexCliVersion: host.expectedCodexCliVersion,
      sessionsDir: host.sessionsDir ?? this.baseConfig.sessionsDir,
      metadataFile,
      modelProviderFile: `${metadataFile}.model-providers.json`,
      hosts: this.hosts,
      defaultHostId: this.defaultHostId
    };
    const runtime = new AppRuntime(config);
    const metadataStore = new SessionMetadataStore(metadataFile);
    const modelProviderStore = new ModelProviderStore(`${metadataFile}.model-providers.json`);
    // A remote host's sessions directory belongs to the remote machine. Do not
    // accidentally scan a same-named local path; remote history is read through
    // app-server and local JSONL parsing is enabled only for local hosts.
    const jsonlSessionParser = host.transport === "local" ? new JsonlSessionParser(config.sessionsDir) : undefined;
    const modelCatalog = new ModelCatalogService(runtime.appServer, {
      configuredModels: () => modelProviderStore.getModelOptions()
    });
    const sessionService = new SessionService(
      runtime.appServer,
      metadataStore,
      jsonlSessionParser,
      modelCatalog,
      runtime.runtimeManager,
      host.transport === "local" && host.id === this.defaultHostId ? this.desktopQuestions : undefined
    );
    const taskStore = new TaskStore(`${metadataFile}.tasks.json`);
    runtime.on("reconnected", () => {
      sessionService.invalidateList();
      modelCatalog.invalidate();
    });
    const sessionModelService = new SessionModelService(
      modelCatalog,
      metadataStore,
      jsonlSessionParser,
      runtime.runtimeManager
    );
    return { host, config, runtime, metadataStore, jsonlSessionParser, modelCatalog, sessionService, sessionModelService, taskStore, modelProviderStore };
  }
}

function safeHostId(hostId: string): string {
  return hostId.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80) || "host";
}


function legacyHost(config: AppConfig): AppHostConfig {
  const transport = config.appServerTransport ?? "local";
  const id = config.defaultHostId ?? (transport === "ssh" ? config.sshAlias ?? "remote" : "local");
  return {
    id,
    name: transport === "ssh" ? config.sshAlias ?? "远程主机" : "本机",
    transport,
    codexCliPath: config.codexCliPath,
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
    expectedCodexCliVersion: config.expectedCodexCliVersion,
    sessionsDir: config.sessionsDir,
    metadataFile: config.metadataFile
  };
}

function readManagedHosts(file: string, configuredHosts: AppHostConfig[]): AppHostConfig[] {
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (!Array.isArray(parsed)) return [];
    const configuredIds = new Set(configuredHosts.map((host) => host.id));
    const configuredAliases = new Set(configuredHosts.map((host) => host.sshAlias).filter(Boolean));
    return parsed.flatMap((value) => {
      if (!value || typeof value !== "object") return [];
      const item = value as Record<string, unknown>;
      const id = typeof item.id === "string" ? item.id.trim() : "";
      const name = typeof item.name === "string" ? item.name.trim() : "";
      const sshAlias = typeof item.sshAlias === "string" ? item.sshAlias.trim() : undefined;
      const sshHost = typeof item.sshHost === "string" ? item.sshHost.trim() : undefined;
      const sshPort = typeof item.sshPort === "number" ? item.sshPort : undefined;
      const sshUser = typeof item.sshUser === "string" ? item.sshUser.trim() : undefined;
      const remoteCodexCliPath = typeof item.remoteCodexCliPath === "string" && item.remoteCodexCliPath.trim() ? item.remoteCodexCliPath.trim() : "codex";
      const sshAuthMethod = item.sshAuthMethod === "password" || item.sshAuthMethod === "private_key" || item.sshAuthMethod === "config" ? item.sshAuthMethod : "config";
      const sshPassword = typeof item.sshPassword === "string" ? item.sshPassword : undefined;
      const sshPrivateKey = typeof item.sshPrivateKey === "string" ? item.sshPrivateKey : undefined;
      if (!id || !name || (!sshAlias && !sshHost) || (sshAlias && !/^[A-Za-z0-9_.@:-]+$/.test(sshAlias)) || !/^[A-Za-z0-9_./:+-]+$/.test(remoteCodexCliPath)
        || configuredIds.has(id) || (sshAlias && configuredAliases.has(sshAlias)) || /[\/\\]/.test(id) || id === "." || id === "..") return [];
      return [{ id, name, transport: "ssh", codexCliPath: remoteCodexCliPath, sshAlias, sshHost, sshPort, sshUser, sshAuthMethod, sshPassword, sshPrivateKey, remoteCodexCliPath } satisfies AppHostConfig];
    });
  } catch (error) {
    console.error(`[codex host registry] failed to read managed hosts from ${file}`, error);
    return [];
  }
}

function validateSshInputs(input: {
  sshAlias?: string | null;
  sshHost?: string;
  sshPort?: number;
  sshUser?: string;
  sshAuthMethod?: "config" | "password" | "private_key";
  sshPassword?: string;
  sshPrivateKey?: string;
  remoteCodexCliPath: string;
}): void {
  if (!input.sshAlias && !input.sshHost) throw new Error("SSH alias 或主机地址至少填写一个");
  if (input.sshAlias && !/^[A-Za-z0-9_.@:-]+$/.test(input.sshAlias)) throw new Error("SSH alias 只能包含字母、数字、点、下划线、@、冒号或连字符");
  if (input.sshHost && !/^[A-Za-z0-9_.:\[\]-]+$/.test(input.sshHost)) throw new Error("SSH 主机地址格式不正确");
  if (input.sshPort !== undefined && (!Number.isInteger(input.sshPort) || input.sshPort < 1 || input.sshPort > 65535)) throw new Error("SSH 端口必须是 1 到 65535");
  if (input.sshUser && !/^[A-Za-z0-9_.@-]+$/.test(input.sshUser)) throw new Error("SSH 用户名格式不正确");
  if (input.sshAuthMethod === "password" && !input.sshPassword) throw new Error("密码认证需要填写 SSH 密码");
  if (input.sshAuthMethod === "private_key" && !input.sshPrivateKey) throw new Error("密钥认证需要填写私钥内容");
  if (!input.remoteCodexCliPath || !/^[A-Za-z0-9_./:+-]+$/.test(input.remoteCodexCliPath)) throw new Error("远程 Codex CLI 路径格式不正确");
}

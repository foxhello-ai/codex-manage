import type { DesktopQuestionService } from "./DesktopQuestionService";
import type { AppConfig, AppHostConfig } from "../config";
import { AppRuntime } from "./AppRuntime";
import { JsonlSessionParser } from "./JsonlSessionParser";
import { ModelCatalogService } from "./ModelCatalogService";
import { SessionMetadataStore } from "./SessionMetadataStore";
import { SessionModelService } from "./SessionModelService";
import { SessionService } from "./SessionService";
import { TaskStore } from "./TaskStore";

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
};

export type HostRuntimeSnapshot = {
  id: string;
  name: string;
  transport: AppHostConfig["transport"];
  sshAlias: string | null;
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

  constructor(private readonly baseConfig: AppConfig, private readonly desktopQuestions?: DesktopQuestionService) {
    this.hosts = baseConfig.hosts?.length ? baseConfig.hosts : [legacyHost(baseConfig)];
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

  snapshots(): HostRuntimeSnapshot[] {
    return this.list().map(({ host, runtime }) => {
      const snapshot = runtime.getSnapshot();
      return {
        id: host.id,
        name: host.name,
        transport: host.transport,
        sshAlias: host.sshAlias ?? null,
        codexCliPath: host.codexCliPath,
        codexCliVersion: snapshot.codexCliVersion,
        codexVersionError: snapshot.codexVersionError,
        appServer: snapshot.appServer,
        connection: snapshot.connection
      };
    });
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
      sshPath: host.sshPath,
      remoteCodexCliPath: host.remoteCodexCliPath,
      expectedCodexCliVersion: host.expectedCodexCliVersion,
      sessionsDir: host.sessionsDir ?? this.baseConfig.sessionsDir,
      metadataFile,
      hosts: this.hosts,
      defaultHostId: this.defaultHostId
    };
    const runtime = new AppRuntime(config);
    const metadataStore = new SessionMetadataStore(metadataFile);
    // A remote host's sessions directory belongs to the remote machine. Do not
    // accidentally scan a same-named local path; remote history is read through
    // app-server and local JSONL parsing is enabled only for local hosts.
    const jsonlSessionParser = host.transport === "local" ? new JsonlSessionParser(config.sessionsDir) : undefined;
    const modelCatalog = new ModelCatalogService(runtime.appServer);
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
    return { host, config, runtime, metadataStore, jsonlSessionParser, modelCatalog, sessionService, sessionModelService, taskStore };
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
    sshPath: config.sshPath,
    remoteCodexCliPath: config.remoteCodexCliPath,
    expectedCodexCliVersion: config.expectedCodexCliVersion,
    sessionsDir: config.sessionsDir,
    metadataFile: config.metadataFile
  };
}

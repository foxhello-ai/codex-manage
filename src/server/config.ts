import { readSecureAccess } from "./secureAccess";
import { existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_OWNER_NAME = "Jamie Chen";
export const DEFAULT_OWNER_EMAIL = "jamie@local";
export const CHATGPT_BUNDLED_CODEX_CLI_PATH = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex";

type AppServerTransport = "local" | "ssh";

export type AppHostConfig = {
  id: string;
  name: string;
  transport: AppServerTransport;
  codexCliPath: string;
  sshAlias?: string;
  sshPath?: string;
  remoteCodexCliPath?: string;
  expectedCodexCliVersion?: string;
  sessionsDir?: string;
  metadataFile?: string;
};

type AppConfig = {
  secureAccess?: ReturnType<typeof readSecureAccess>;
  host: string;
  port: number;
  password: string;
  defaultPassword: boolean;
  ownerName: string;
  ownerEmail: string;
  sessionSecret: string;
  codexCliPath: string;
  appServerTransport?: AppServerTransport;
  sshAlias?: string;
  sshPath?: string;
  remoteCodexCliPath?: string;
  expectedCodexCliVersion?: string;
  sessionsDir: string;
  metadataFile: string;
  collaborationFile?: string;
  clientDir: string;
  hosts?: AppHostConfig[];
  defaultHostId?: string;
  autoReleaseEnabled?: boolean;
  desktopQueueEnabled?: boolean;
};

function readPort(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function expandHome(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/")) return join(homedir(), path.slice(2));
  return path;
}

export function getDefaultCodexCliPath(): string {
  return process.platform === "darwin" && existsSync(CHATGPT_BUNDLED_CODEX_CLI_PATH)
    ? CHATGPT_BUNDLED_CODEX_CLI_PATH
    : "codex";
}

export function validateCodexCliVersion(actualVersion: string, expectedVersion: string | undefined): void {
  if (!expectedVersion) return;

  const normalize = (version: string) => version.trim().replace(/^codex-cli\s+/i, "");
  if (normalize(actualVersion) !== normalize(expectedVersion)) {
    throw new Error(`Codex CLI 版本不匹配：期望 ${expectedVersion}，实际 ${actualVersion}`);
  }
}

export function loadConfig(): AppConfig {
  const host = process.env.CODEX_WEB_HOST?.trim() || "127.0.0.1";
  const production = process.env.NODE_ENV === "production";
  const port = readPort(process.env.CODEX_WEB_PORT, production ? 4310 : 14318);
  const password = process.env.CODEX_WEB_PASSWORD ?? "admin";
  const defaultPassword = password.trim().toLowerCase() === "admin";
  const localDev = !production && (host === "127.0.0.1" || host === "::1") && port === 14318;
  if (!password.trim() || (defaultPassword && !localDev)) {
    throw new Error("Set a non-default CODEX_WEB_PASSWORD before starting this server");
  }
  const ownerName = process.env.CODEX_OWNER_NAME?.trim() || DEFAULT_OWNER_NAME;
  const ownerEmail = process.env.CODEX_OWNER_EMAIL?.trim() || DEFAULT_OWNER_EMAIL;
  const sessionSecret = process.env.CODEX_WEB_SESSION_SECRET ?? randomBytes(32).toString("hex");
  const expectedCodexCliVersion = process.env.CODEX_EXPECTED_CLI_VERSION?.trim() || undefined;
  const appServerTransport = (process.env.CODEX_MANAGE_TRANSPORT?.trim().toLowerCase() || "local") as AppServerTransport;
  if (appServerTransport !== "local" && appServerTransport !== "ssh") {
    throw new Error("CODEX_MANAGE_TRANSPORT must be local or ssh");
  }
  const sshAlias = process.env.CODEX_MANAGE_SSH_ALIAS?.trim() || undefined;
  if (appServerTransport === "ssh" && !sshAlias) {
    throw new Error("Set CODEX_MANAGE_SSH_ALIAS when CODEX_MANAGE_TRANSPORT=ssh");
  }
  const sshPath = process.env.CODEX_MANAGE_SSH_PATH?.trim() || "ssh";
  const remoteCodexCliPath = process.env.CODEX_MANAGE_REMOTE_CODEX_PATH?.trim() || "codex";
  const codexCliPath = process.env.CODEX_CLI_PATH?.trim() || getDefaultCodexCliPath();
  const defaultHostId = process.env.CODEX_MANAGE_DEFAULT_HOST_ID?.trim()
    || (appServerTransport === "ssh" ? sshAlias ?? "remote" : "local");
  const hosts = parseHostConfigs(process.env.CODEX_MANAGE_HOSTS, {
    id: defaultHostId,
    name: appServerTransport === "ssh" ? sshAlias ?? "远程主机" : "本机",
    transport: appServerTransport,
    codexCliPath,
    sshAlias,
    sshPath,
    remoteCodexCliPath,
    expectedCodexCliVersion,
    sessionsDir: expandHome(process.env.CODEX_SESSIONS_DIR ?? "~/.codex/sessions"),
    metadataFile: expandHome(process.env.CODEX_MANAGE_METADATA_FILE ?? join(process.cwd(), ".codex-manage/session-metadata.json"))
  }, defaultHostId);
  if (hosts.some(({ id }) => id.length > 120 || id === "." || id === ".." || /[\/\\]/.test(id))) {
    throw new Error("Host ids must be valid single URL segments of at most 120 characters");
  }
  const resolvedDefaultHostId = hosts.some((host) => host.id === defaultHostId) ? defaultHostId : hosts[0].id;

  return {
    host,
    secureAccess: readSecureAccess(host, password, sessionSecret),
    port,
    password,
    defaultPassword,
    ownerName,
    ownerEmail,
    sessionSecret,
    codexCliPath,
    appServerTransport,
    sshAlias,
    sshPath,
    remoteCodexCliPath,
    expectedCodexCliVersion,
    autoReleaseEnabled: process.env.CODEX_MANAGE_AUTO_RELEASE !== "0",
    desktopQueueEnabled: process.env.CODEX_MANAGE_DESKTOP_QUEUE !== "0",
    sessionsDir: expandHome(process.env.CODEX_SESSIONS_DIR ?? "~/.codex/sessions"),
    metadataFile: expandHome(process.env.CODEX_MANAGE_METADATA_FILE ?? join(process.cwd(), ".codex-manage/session-metadata.json")),
    collaborationFile: expandHome(process.env.CODEX_MANAGE_COLLABORATION_FILE ?? join(process.cwd(), ".codex-manage/collaboration.json")),
    clientDir: expandHome(process.env.CODEX_WEB_CLIENT_DIR ?? join(process.cwd(), "dist/client")),
    hosts,
    defaultHostId: resolvedDefaultHostId
  };
}

export type { AppConfig, AppServerTransport };

function parseHostConfigs(raw: string | undefined, fallback: AppHostConfig, defaultHostId: string): AppHostConfig[] {
  if (!raw?.trim()) return [fallback];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("CODEX_MANAGE_HOSTS must be valid JSON");
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error("CODEX_MANAGE_HOSTS must be a non-empty JSON array");
  }

  const hosts = parsed.map((value, index) => {
    if (!value || typeof value !== "object") throw new Error(`CODEX_MANAGE_HOSTS[${index}] must be an object`);
    const item = value as Record<string, unknown>;
    const id = readHostString(item.id) ?? readHostString(item.name);
    if (!id) throw new Error(`CODEX_MANAGE_HOSTS[${index}] requires id`);
    const transport = (readHostString(item.transport) ?? "local").toLowerCase() as AppServerTransport;
    if (transport !== "local" && transport !== "ssh") throw new Error(`Invalid transport for host ${id}`);
    const host: AppHostConfig = {
      id,
      name: readHostString(item.name) ?? id,
      transport,
      codexCliPath: readHostString(item.codexCliPath) ?? (transport === "local" ? fallback.codexCliPath : fallback.remoteCodexCliPath ?? "codex"),
      sshAlias: readHostString(item.sshAlias),
      sshPath: readHostString(item.sshPath) ?? fallback.sshPath,
      remoteCodexCliPath: readHostString(item.remoteCodexCliPath) ?? fallback.remoteCodexCliPath,
      expectedCodexCliVersion: readHostString(item.expectedCodexCliVersion) ?? fallback.expectedCodexCliVersion,
      sessionsDir: readHostString(item.sessionsDir) ? expandHome(readHostString(item.sessionsDir)!) : fallback.sessionsDir,
      metadataFile: readHostString(item.metadataFile) ? expandHome(readHostString(item.metadataFile)!) : undefined
    };
    if (transport === "ssh" && !host.sshAlias) throw new Error(`SSH host ${id} requires sshAlias`);
    return host;
  });
  const ids = new Set<string>();
  for (const host of hosts) {
    if (ids.has(host.id)) throw new Error(`Duplicate host id: ${host.id}`);
    ids.add(host.id);
  }
  if (!ids.has(defaultHostId)) throw new Error(`Default host ${defaultHostId} is not configured in CODEX_MANAGE_HOSTS`);
  return hosts;
}

function readHostString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export type SshConfigEntry = {
  alias: string;
  hostName: string | null;
  user: string | null;
  port: string | null;
};

export type SshConfigResult = {
  path: string;
  available: boolean;
  entries: SshConfigEntry[];
};

/** Read safe, non-secret host metadata from the server's local SSH config. */
export async function listSshConfigEntries(path = process.env.CODEX_MANAGE_SSH_CONFIG?.trim() || join(homedir(), ".ssh", "config")): Promise<SshConfigResult> {
  try {
    const content = await readFile(path, "utf8");
    return { path, available: true, entries: parseSshConfig(content) };
  } catch (error) {
    if (isMissingFile(error)) return { path, available: false, entries: [] };
    throw error;
  }
}

export function parseSshConfig(content: string): SshConfigEntry[] {
  const entries: SshConfigEntry[] = [];
  let aliases: string[] = [];
  let hostName: string | null = null;
  let user: string | null = null;
  let port: string | null = null;
  const flush = () => {
    for (const alias of aliases) {
      const previous = entries.find((entry) => entry.alias === alias);
      const next = { alias, hostName: hostName ?? previous?.hostName ?? null, user: user ?? previous?.user ?? null, port: port ?? previous?.port ?? null };
      const index = entries.findIndex((entry) => entry.alias === alias);
      if (index >= 0) entries[index] = next; else entries.push(next);
    }
    aliases = []; hostName = null; user = null; port = null;
  };

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+#.*$/, "").trim();
    if (!line || line.startsWith("#")) continue;
    const match = line.match(/^(\S+)\s+(.*)$/);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const value = match[2].trim();
    if (key === "host") {
      flush();
      aliases = value.split(/\s+/).filter((item) => item && !/[*!?]/.test(item));
      continue;
    }
    if (!aliases.length) continue;
    if (key === "hostname") hostName = value;
    else if (key === "user") user = value;
    else if (key === "port") port = value;
  }
  flush();

  const unique = new Map<string, SshConfigEntry>();
  for (const entry of entries) unique.set(entry.alias, entry);
  return [...unique.values()].sort((a, b) => a.alias.localeCompare(b.alias));
}

function isMissingFile(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "ENOENT");
}

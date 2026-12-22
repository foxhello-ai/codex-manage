import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HostRuntimeRegistry } from "./HostRuntimeRegistry";
import type { AppConfig } from "../config";

function config(root: string): AppConfig {
  return {
    host: "127.0.0.1", port: 14318, password: "admin", defaultPassword: true,
    ownerName: "Owner", ownerEmail: "owner@local", sessionSecret: "test", codexCliPath: "codex",
    sessionsDir: join(root, "local-sessions"), metadataFile: join(root, "metadata.json"), clientDir: join(root, "client"),
    hosts: [
      { id: "local", name: "Local", transport: "local", codexCliPath: "codex", sessionsDir: join(root, "local-sessions") },
      { id: "oracle", name: "Oracle", transport: "ssh", codexCliPath: "codex", sshAlias: "oracle.server4", remoteCodexCliPath: "codex", sessionsDir: "~/.codex/sessions" }
    ], defaultHostId: "local"
  };
}

describe("HostRuntimeRegistry", () => {
  it("creates isolated runtimes and does not scan remote JSONL locally", async () => {
    const root = await mkdtemp(join(tmpdir(), "codex-manage-hosts-"));
    try {
      const registry = new HostRuntimeRegistry(config(root));
      expect(registry.list()).toHaveLength(2);
      expect(registry.getDefault().host.id).toBe("local");
      expect(registry.get("local")?.jsonlSessionParser).toBeDefined();
      expect(registry.get("oracle")?.jsonlSessionParser).toBeUndefined();
      expect(registry.get("local")?.metadataStore).not.toBe(registry.get("oracle")?.metadataStore);
      expect(registry.snapshots().map((item) => item.id)).toEqual(["local", "oracle"]);
      await registry.stopAll();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

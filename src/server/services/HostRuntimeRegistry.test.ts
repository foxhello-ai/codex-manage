import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { HostRuntimeRegistry } from "./HostRuntimeRegistry";
import { AppRuntime } from "./AppRuntime";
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


  it("tests the local host through the app-server health check", async () => {
    const root = await mkdtemp(join(tmpdir(), "codex-manage-hosts-"));
    const checkConnection = vi.spyOn(AppRuntime.prototype, "checkConnection").mockResolvedValue({ ok: true, latencyMs: 7, error: null });
    try {
      const registry = new HostRuntimeRegistry(config(root));
      await expect(registry.testHost("local")).resolves.toMatchObject({
        ok: true, sshAlias: "local", remoteCodexCliPath: "codex", latencyMs: 7,
        output: "本地 Codex app-server 连接可用"
      });
      expect(checkConnection).toHaveBeenCalledTimes(1);
      await registry.stopAll();
    } finally {
      checkConnection.mockRestore();
      await rm(root, { recursive: true, force: true });
    }
  });


  it("adds a manual SSH host with password credentials and reloads it without exposing secrets in snapshots", async () => {
    const root = await mkdtemp(join(tmpdir(), "codex-manage-hosts-"));
    const start = vi.spyOn(AppRuntime.prototype, "start").mockResolvedValue();
    const stop = vi.spyOn(AppRuntime.prototype, "stop").mockResolvedValue();
    try {
      const registry = new HostRuntimeRegistry(config(root));
      const added = await registry.addHost({
        name: "手工主机", sshHost: "10.0.0.20", sshPort: 2222, sshUser: "deploy",
        sshAuthMethod: "password", sshPassword: "super-secret", remoteCodexCliPath: "codex"
      });
      expect(added).toMatchObject({ name: "手工主机", transport: "ssh", sshAlias: null, sshHost: "10.0.0.20", sshPort: 2222, sshUser: "deploy", sshAuthMethod: "password" });
      expect(JSON.stringify(added)).not.toContain("super-secret");
      const reloaded = new HostRuntimeRegistry(config(root));
      expect(reloaded.get(added.id)?.host).toMatchObject({ sshHost: "10.0.0.20", sshPort: 2222, sshUser: "deploy", sshAuthMethod: "password", sshPassword: "super-secret" });
      await registry.stopAll();
      await reloaded.stopAll();
    } finally {
      start.mockRestore();
      stop.mockRestore();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("adds an SSH host at runtime and persists only safe host configuration", async () => {
    const root = await mkdtemp(join(tmpdir(), "codex-manage-hosts-"));
    const start = vi.spyOn(AppRuntime.prototype, "start").mockResolvedValue();
    const stop = vi.spyOn(AppRuntime.prototype, "stop").mockResolvedValue();
    try {
      const registry = new HostRuntimeRegistry(config(root));
      const added = await registry.addHost({ name: "生产服务器", sshAlias: "prod-server", remoteCodexCliPath: "codex" });
      expect(added).toMatchObject({ name: "生产服务器", transport: "ssh", sshAlias: "prod-server" });
      expect(registry.get(added.id)?.host.remoteCodexCliPath).toBe("codex");
      expect(start).toHaveBeenCalledTimes(1);

      const reloaded = new HostRuntimeRegistry(config(root));
      expect(reloaded.snapshots().map((item) => item.sshAlias)).toEqual([null, "oracle.server4", "prod-server"]);
      await registry.stopAll();
      await reloaded.stopAll();
    } finally {
      start.mockRestore();
      stop.mockRestore();
      await rm(root, { recursive: true, force: true });
    }
  });
});

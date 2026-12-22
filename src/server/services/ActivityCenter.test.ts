import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { ActivityCenter } from "./ActivityCenter";
import type { HostRuntimeRegistry } from "./HostRuntimeRegistry";
import { EventHub } from "./EventHub";

function setup() {
  const hosts = ["local", "ssh"].map(id => ({
    host: { id },
    runtime: Object.assign(new EventEmitter(), { runtimeManager: { eventHub: new EventHub() } }),
    taskStore: { list: async () => id === "ssh" ? [{ sessionIds: ["same"], name: "部署" }] : [] },
    sessionService: { cachedTitle: () => "本机检查" }
  }));
  const notify = vi.fn();
  const center = new ActivityCenter({ list: () => hosts } as unknown as HostRuntimeRegistry, notify);
  const [local, ssh] = hosts.map(h => h.runtime.runtimeManager.eventHub);
  return { center, notify, local: local!, ssh: ssh!, runtime: hosts[1]!.runtime };
}

describe("ActivityCenter", () => {
  it("isolates identical thread ids, tracks without a socket, and never pushes message content", async () => {
    const { center, notify, local, ssh } = setup();
    local.publish("same", "session_status", { runtime: { status: "running" } });
    for (const status of ["running", "waiting_approval", "waiting_approval"]) {
      ssh.publish("same", "session_status", { runtime: { status, lastError: "private" } });
    }
    expect(notify).toHaveBeenCalledTimes(1);
    expect((await center.snapshot()).runs).toEqual(expect.arrayContaining([
      expect.objectContaining({ hostId: "ssh", title: "部署", status: "waiting_approval" }),
      expect.objectContaining({ hostId: "local", title: "本机检查", status: "running" })
    ]));
    ssh.publish("same", "session_status", { runtime: { status: "waiting_input" } });
    ssh.publish("same", "turn_completed", { turn: { status: "completed", output: "private" } });
    local.publish("same", "turn_completed", { turn: { status: "failed", error: "private" } });
    expect((await center.snapshot()).notices.map(n => n.kind)).toEqual(["failed", "completed", "approval"]);
    expect(JSON.stringify(notify.mock.calls)).not.toMatch(/private|本机检查|部署/);
    center.dispose();
    ssh.publish("after", "turn_completed", {});
    expect(notify).toHaveBeenCalledTimes(3);
  });

  it("emits once per outage, ignores newly opened idle threads and bounds completed history only", async () => {
    const { center, notify, local, runtime } = setup();
    runtime.emit("hostOffline"); runtime.emit("hostOffline"); runtime.emit("hostOnline"); runtime.emit("hostOffline");
    local.publish("idle", "session_status", { runtime: { status: "waiting_input" } });
    expect(notify).toHaveBeenCalledTimes(2);
    local.publish("active", "session_status", { runtime: { status: "waiting_user" } });
    for (let id = 0; id <= 100; id++) local.publish(String(id), "turn_completed", { turn: { status: "completed" } });
    const feed = await center.snapshot();
    expect(feed.notices).toHaveLength(100);
    expect(feed.runs).toHaveLength(101);
    expect(feed.runs.some(r => r.sessionId === "active")).toBe(true);
    expect(feed.runs.some(r => r.sessionId === "0")).toBe(false);
    center.dispose();
    expect(runtime.listenerCount("hostOffline")).toBe(0);
  });
});

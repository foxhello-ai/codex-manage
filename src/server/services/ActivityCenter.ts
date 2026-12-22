import { randomUUID } from "node:crypto";
import type { ActivityFeed, ActivityNotice, ActivityStatus, BackgroundRun, RuntimeSnapshot, WebSessionEvent } from "../../shared/models";
import type { HostRuntimeRegistry } from "./HostRuntimeRegistry";

// Observe the management server's runtimes, not the currently open browser socket.
// Never scan a remote history directory or forward command / message payloads.
export class ActivityCenter {
  private readonly active = new Map<string, BackgroundRun>();
  private readonly recent = new Map<string, BackgroundRun>();
  private readonly notices: ActivityNotice[] = [];
  private readonly offline = new Set<string>();
  private readonly cleanup: Array<() => void> = [];

  constructor(private registry: HostRuntimeRegistry, private notify: (notice: ActivityNotice) => void) {
    for (const { host, runtime } of registry.list()) {
      const disconnect = () => {
        if (this.offline.has(host.id)) return;
        this.offline.add(host.id);
        this.notice(host.id, "disconnected");
      };
      const connect = () => this.offline.delete(host.id);
      runtime.on("hostOffline", disconnect);
      runtime.on("hostOnline", connect);
      this.cleanup.push(runtime.runtimeManager.eventHub.observe(event => this.observe(host.id, event)),
        () => runtime.off("hostOffline", disconnect), () => runtime.off("hostOnline", connect));
    }
  }

  dispose() { this.cleanup.splice(0).forEach(stop => stop()); }

  private notice(hostId: string, kind: ActivityNotice["kind"], sessionId?: string) {
    const notice = { id: randomUUID(), hostId, sessionId, kind, createdAt: new Date().toISOString() };
    this.notices.unshift(notice);
    this.notices.length = Math.min(100, this.notices.length);
    this.notify(notice);
  }

  private observe(hostId: string, event: WebSessionEvent) {
    if (event.type !== "session_status" && event.type !== "turn_completed") return;
    const sessionId = event.threadId;
    const key = JSON.stringify([hostId, sessionId]);
    const previous = this.active.get(key);
    let status: ActivityStatus;
    if (event.type === "turn_completed") {
      const turn = event.payload.turn as { status?: string; error?: unknown } | undefined;
      status = turn?.error || ["failed", "interrupted", "cancelled"].includes(turn?.status ?? "") ? "failed" : "completed";
    } else {
      const runtime = event.payload.runtime as RuntimeSnapshot;
      if (runtime.status === "starting" || runtime.status === "running" || runtime.status === "waiting_user" || runtime.status === "waiting_approval") {
        status = runtime.status;
      } else if (previous && (runtime.status === "exited" || runtime.status === "failed")) {
        status = "failed";
      } else {
        // waiting_input can also mean a newly opened thread. Only a turn event confirms completion.
        if (runtime.status === "history" || runtime.status === "waiting_input") this.active.delete(key);
        return;
      }
    }
    if (previous?.status === status) return;
    const run = { hostId, sessionId, updatedAt: event.createdAt, status, title: "" };
    if (status === "completed" || status === "failed") {
      this.active.delete(key);
      if (this.recent.get(key)?.status === status) return;
      this.recent.set(key, run);
      if (this.recent.size > 100) this.recent.delete(this.recent.keys().next().value!);
      this.notice(hostId, status, sessionId);
    } else {
      this.recent.delete(key);
      this.active.set(key, run);
      if (status === "waiting_approval" || status === "waiting_user") this.notice(hostId, "approval", sessionId);
    }
  }

  async snapshot(): Promise<ActivityFeed> {
    const runs = [...this.active.values(), ...this.recent.values()].map(run => ({ ...run }));
    const notices = this.notices.slice();
    await Promise.all(this.registry.list().map(async ({ host, taskStore, sessionService }) => {
      const rows = runs.filter(run => run.hostId === host.id);
      if (!rows.length) return;
      const groups = await taskStore.list([]).catch(() => []);
      for (const run of rows) {
        const group = groups.find(task => task.sessionIds.includes(run.sessionId));
        run.title = group?.name || sessionService.cachedTitle(run.sessionId) || `会话 ${run.sessionId.slice(-8)}`;
      }
    }));
    return { runs: runs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), notices };
  }
}

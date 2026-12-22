import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { apiRequest } from "../shared/api";
import type { ActivityFeed, ActivityNotice, BackgroundRun, HostSummary } from "../shared/models";
import { buildSessionDetailPath } from "./sessionRoute";
import { UiIcon } from "./UiIcon";

const noticeLabels = { approval: "有新的待处理请求", completed: "任务已完成", failed: "任务未完成", disconnected: "主机连接异常" };
const runLabels = { starting: "启动中", running: "运行中", waiting_approval: "等待审批", waiting_user: "等待回复", completed: "已完成", failed: "失败" };
const ended = (run: BackgroundRun) => run.status === "completed" || run.status === "failed";
const needsAction = (run: BackgroundRun) => run.status === "waiting_approval" || run.status === "waiting_user";
const timestamp = (date: string) => new Date(date).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
const link = (item: ActivityNotice) => item.sessionId ? buildSessionDetailPath(item.sessionId, item.hostId) : "/settings/hosts";
const readKey = "codex-manage-read-notice";

export function useActivity(enabled: boolean) {
  const [feed, setFeed] = useState<ActivityFeed>({ runs: [], notices: [] });
  const [error, setError] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [toast, setToast] = useState<ActivityNotice>();
  const latest = useRef<string | null | undefined>(undefined);
  const [read, setRead] = useState(() => { try { return localStorage.getItem(readKey); } catch { return null; } });
  useEffect(() => {
    if (!enabled) return;
    let running = false;
    const controller = new AbortController();
    async function poll() {
      if (running || document.hidden || !navigator.onLine) return;
      running = true;
      try {
        const next = await apiRequest<ActivityFeed>("/api/activity", { signal: controller.signal });
        if (controller.signal.aborted) return;
        const first = next.notices[0];
        if (first && latest.current !== undefined && latest.current !== first.id) setToast(first);
        latest.current = first?.id ?? null;
        setFeed(next);
        setError(false);
        setLoaded(true);
      } catch { if (!controller.signal.aborted) setError(true); }
      finally { running = false; }
    }
    void poll();
    const timer = window.setInterval(poll, 5000);
    document.addEventListener("visibilitychange", poll);
    window.addEventListener("online", poll);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
      window.removeEventListener("online", poll);
    };
  }, [enabled]);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(undefined), 6000);
    return () => window.clearTimeout(timer);
  }, [toast]);
  const seen = feed.notices.findIndex(item => item.id === read);
  const unread = seen < 0 ? feed.notices.length : seen;
  function markRead() {
    const id = feed.notices[0]?.id;
    if (!id) return;
    setRead(id);
    setToast(undefined);
    try { localStorage.setItem(readKey, id); } catch { /* in-memory only */ }
  }
  return { feed, error, loaded, toast, unread, markRead, dismiss: () => setToast(undefined), active: feed.runs.filter(run => !ended(run)).length };
}

type Activity = ReturnType<typeof useActivity>;
export function ActivityToast({ activity, hosts }: { activity: Activity; hosts: HostSummary[] }) {
  const item = activity.toast;
  if (!item) return null;
  return <div className="activityToast" role="status">
    <a href={link(item)}><UiIcon name="bell" /><span>{hosts.find(h => h.id === item.hostId)?.name ?? item.hostId} · {noticeLabels[item.kind]}</span></a>
    <button type="button" aria-label="关闭提醒" onClick={activity.dismiss}><UiIcon name="close" /></button>
  </div>;
}

function ActivityHostFilter({ hosts, value, onChange }: { hosts: HostSummary[]; value: string; onChange: (hostId: string) => void }) {
  const [open, setOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState<CSSProperties>();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const selected = hosts.find((host) => host.id === value);

  function repositionMenu() {
    const rect = button.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(280, Math.max(220, window.innerWidth - 32));
    const margin = 16;
    const maxHeight = Math.min(360, Math.max(160, window.innerHeight - margin * 2));
    const left = Math.max(margin, Math.min(rect.right - width, window.innerWidth - width - margin));
    const below = window.innerHeight - rect.bottom - margin;
    const above = below < 190 && rect.top > below;
    const top = above
      ? Math.max(margin, rect.top - Math.min(maxHeight, rect.top - margin) - 7)
      : Math.min(window.innerHeight - margin - 80, rect.bottom + 7);
    setMenuStyle({ position: "fixed", left, top, right: "auto", width, maxHeight });
  }

  useLayoutEffect(() => {
    if (!open) { setMenuStyle(undefined); return; }
    repositionMenu();
    const update = () => repositionMenu();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  return <div ref={root} className="activityHostFilter">
    <select className="activityHostFilterNative" aria-label="按主机筛选" value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">全部主机</option>
      {hosts.map((host) => <option key={host.id} value={host.id}>{host.name}</option>)}
    </select>
    <button ref={button} type="button" className="activityHostFilterButton" aria-label="打开主机筛选" aria-haspopup="listbox" aria-controls="activity-host-filter-menu" aria-expanded={open} onClick={() => setOpen((current) => !current)}>
      <span><strong>{selected?.name ?? "全部主机"}</strong><small>{selected ? (selected.transport === "ssh" ? "SSH" : "本机") : `${hosts.length} 台主机`}</small></span>
      <UiIcon name="chevronDown" />
    </button>
    {open ? <div id="activity-host-filter-menu" className="activityHostFilterMenu" style={menuStyle} role="listbox" aria-label="后台任务主机列表">
      <button type="button" role="option" aria-selected={!value} className={`activityHostFilterOption${!value ? " selected" : ""}`} onClick={() => { onChange(""); setOpen(false); }}><span><strong>全部主机</strong><small>查看所有主机的后台运行状态</small></span>{!value ? <b>✓</b> : null}</button>
      {hosts.map((host) => <button type="button" role="option" aria-selected={host.id === value} className={`activityHostFilterOption${host.id === value ? " selected" : ""}`} key={host.id} onClick={() => { onChange(host.id); setOpen(false); }}><span><strong>{host.name}</strong><small>{host.transport === "ssh" ? `SSH · ${host.sshAlias ?? "远程主机"}` : "本机运行时"}</small></span>{host.id === value ? <b>✓</b> : null}</button>)}
    </div> : null}
  </div>;
}

export function TaskCenter({ activity, hosts, onBack, available, runtimeIssue, taskPanel, onOpenSessionGroups }: { available?: boolean; activity: Activity; hosts: HostSummary[]; onBack: () => void; runtimeIssue?: string | null; taskPanel?: ReactNode; onOpenSessionGroups?: () => void }) {
  const [filter, setFilter] = useState("");
  const [tab, setTab] = useState<"active" | "history" | "notices">("active");
  const [section, setSection] = useState<"background" | "sessions">("background");
  const { feed, error, loaded, unread, markRead } = activity;
  const runs = feed.runs.filter(run => !filter || run.hostId === filter);
  const visible = runs.filter(run => ended(run) === (tab === "history")).sort((a, b) => Number(needsAction(b)) - Number(needsAction(a)));
  const notices = feed.notices.filter(item => !filter || item.hostId === filter);
  const hostName = (id: string) => hosts.find(h => h.id === id)?.name ?? id;
  return <section className="taskCenter" aria-label="运行中心">
    <header className="managementHeader">
      <button className="iconButton" aria-label="返回会话列表" onClick={onBack}><UiIcon name="back" /></button>
      <div className="taskCenterHeading">
        <h2>{section === "sessions" ? "会话分组" : "运行中心"}</h2>
        <p>{section === "sessions" ? "把同一工作主题下的多个会话放在一起管理" : "跨主机查看运行中、等待审批和最近完成的请求"}</p>
      </div>
      {section === "background" ? <ActivityHostFilter hosts={hosts} value={filter} onChange={setFilter} /> : null}
    </header>
    {taskPanel ? <div className="taskCenterModes" role="tablist" aria-label="任务中心视图">
      <button type="button" role="tab" aria-selected={section === "background"} onClick={() => setSection("background")}>运行状态</button>
      <button type="button" role="tab" aria-selected={section === "sessions"} onClick={() => { setSection("sessions"); onOpenSessionGroups?.(); }}>会话分组</button>
    </div> : null}
    <div className="taskCenterExplain">
      <UiIcon name={section === "sessions" ? "folder" : "tasks"} />
      <div><strong>{section === "sessions" ? "会话分组是整理工具" : "运行中心解决什么问题？"}</strong><p>{section === "sessions" ? "手动把同一项目或需求的多个会话放在一起；不会自动运行命令。" : "它不是创建任务的地方：发送消息后，正在运行、等待审批、等待回复或连接异常的请求会集中显示在这里。切换会话、主机甚至手机页面后，也能从这里直接回到现场。"}</p>{section === "background" ? <ul className="taskCenterBenefits"><li>长时间命令不用一直停留在原会话里等待</li><li>待审批和连接异常会优先显示，避免漏处理</li><li>“最近结束”保留结果入口，便于回看失败原因</li></ul> : null}</div>
    </div>
    {runtimeIssue && section === "background" ? <p className="errorBanner" role="alert">运行中心暂不可用：{runtimeIssue}</p> : null}
    {section === "sessions" ? <div className="taskGroupWorkspace">{taskPanel}</div> : <>
      <div className="activityTabs">
        {([["active", `进行中 ${runs.filter(run => !ended(run)).length}`], ["history", "最近结束"], ["notices", `通知${unread ? ` ${unread}` : ""}`]] as const).map(([id, label]) =>
          <button key={id} aria-pressed={tab === id} onClick={() => setTab(id)}>{label}</button>)}
      </div>
      {error ? <p className="errorBanner" role="alert">暂时无法更新后台任务，正在重试。以下为上次获取的状态。</p> : null}
      {!available ? <p className="activityEmpty">暂时无法读取运行状态，请确认管理服务已更新并连接。</p> : !loaded && !error ? <p role="status">正在读取任务…</p> : tab === "notices" ? <>
        {unread > 0 && <button className="noticeRead" onClick={markRead}>全部标为已读</button>}
        {notices.map(item => <a key={item.id} className="runRow" href={link(item)}>
          <UiIcon name={item.kind === "disconnected" ? "ssh" : "bell"}/>
          <div><strong>{noticeLabels[item.kind]}</strong><small>{hostName(item.hostId)} · {timestamp(item.createdAt)}</small></div>
        </a>)}
        {!notices.length && <p className="activityEmpty">暂无通知</p>}
      </> : <>
        {visible.map(run => <a key={JSON.stringify([run.hostId, run.sessionId])} className="runRow" href={buildSessionDetailPath(run.sessionId, run.hostId)}>
          <div><strong>{run.title}</strong><small>{hostName(run.hostId)} · {timestamp(run.updatedAt)}</small></div>
          <span className={`statusBadge ${run.status}`}>{runLabels[run.status]}</span>
        </a>)}
        {!visible.length && <div className="activityEmpty"><UiIcon name="tasks"/><strong>{tab === "active" ? "暂无进行中的请求" : "暂无已结束的请求"}</strong><p>发送消息后，运行中或等待处理的请求会显示在这里；没有任务时这里会保持为空。</p></div>}
      </>}
      <p className="activityHint">运行中心只负责“监控和回到现场”；会话分组只负责“整理会话”，两者不会互相创建或执行任务。</p>
    </>}
  </section>;
}

import { useEffect, useRef, useState } from "react";
import type { HostSummary } from "../shared/models";
import { UiIcon } from "./UiIcon";

const statusLabels: Record<string, string> = { ready: "正常", starting: "连接中", failed: "异常", idle: "未启动", exited: "已退出" };
export function HostPicker({ hosts, activeHostId, onChange }: { hosts: HostSummary[]; activeHostId?: string; onChange: (hostId: string) => void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLLabelElement>(null);
  const active = hosts.find(host => host.id === activeHostId) ?? hosts[0];
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close); document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", escape); };
  }, [open]);
  if (!active) return null;
  const status = active.appServer?.status ?? "idle";
  return <label ref={root} className={`hostSelectControl hostPicker ${active.transport}`}>
    <UiIcon name={active.transport} />
    <select className="hostPickerNative" aria-label="执行主机" value={activeHostId ?? active.id} onChange={event => onChange(event.target.value)} onPointerDown={event => { event.preventDefault(); setOpen(value => !value); }} onKeyDown={event => { if (event.key === "Enter" || event.key === "ArrowDown") { event.preventDefault(); setOpen(true); } }}>
      {hosts.map(host => <option key={host.id} value={host.id}>{host.name}{host.transport === "ssh" ? " · SSH" : ""}</option>)}
    </select>
    <button type="button" className="hostPickerButton" aria-label="选择执行主机" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <span>{active.name}<small>{active.transport === "ssh" ? "SSH" : "本机"} · {statusLabels[status] ?? status}</small></span><UiIcon name="chevronDown" />
    </button>
    {open ? <div className="hostPickerMenu" role="listbox" aria-label="执行主机列表">{hosts.map(host => { const selected = host.id === active.id; const itemStatus = host.appServer?.status ?? "idle"; return <button type="button" role="option" aria-selected={selected} className={`hostPickerOption${selected ? " selected" : ""}`} key={host.id} onClick={() => { onChange(host.id); setOpen(false); }}><UiIcon name={host.transport} /><span><strong>{host.name}</strong><small>{host.transport === "ssh" ? `SSH · ${host.sshAlias ?? "远程主机"}` : "本机运行时"} · {statusLabels[itemStatus] ?? itemStatus}</small></span>{selected ? <b>✓</b> : null}</button>; })}</div> : null}
  </label>;
}

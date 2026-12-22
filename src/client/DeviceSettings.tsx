import { useEffect, useState } from "react";
import { apiRequest } from "../shared/api";

type InstallPrompt = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
let prompt: InstallPrompt | undefined;
window.addEventListener("beforeinstallprompt", event => {
  event.preventDefault();
  prompt = event as InstallPrompt;
  window.dispatchEvent(new Event("installready"));
});

async function subscription() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return null;
  const registration = await navigator.serviceWorker.getRegistration();
  return await registration?.pushManager.getSubscription() ?? null;
}
async function register(device: PushSubscription, enabled: boolean) {
  await apiRequest("/api/activity/push", { method: "POST", body: JSON.stringify({ enabled, subscription: device }) });
}
export async function disablePush() {
  const device = await subscription();
  if (!device) return;
  try { await register(device, false); } finally { await device.unsubscribe(); }
}
export async function renewPush() {
  const device = await subscription();
  if (device) await register(device, true);
}

export function DeviceSettings({ publicKey }: { publicKey?: string }) {
  const [installed, setInstalled] = useState(() => matchMedia("(display-mode: standalone)").matches || !!(navigator as Navigator & { standalone?: boolean }).standalone);
  const [canInstall, setCanInstall] = useState(!!prompt);
  const [showHelp, setShowHelp] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const supported = window.isSecureContext && "Notification" in window && "PushManager" in window && "serviceWorker" in navigator;
  useEffect(() => {
    const ready = () => setCanInstall(true);
    const done = () => { prompt = undefined; setInstalled(true); setShowHelp(false); };
    window.addEventListener("installready", ready);
    window.addEventListener("appinstalled", done);
    void subscription().then(value => setEnabled(!!value)).catch(() => undefined);
    return () => { window.removeEventListener("installready", ready); window.removeEventListener("appinstalled", done); };
  }, []);
  async function install() {
    if (!prompt) { setShowHelp(!showHelp); return; }
    const current = prompt;
    prompt = undefined;
    setCanInstall(false);
    try { await current.prompt(); await current.userChoice; } catch { setShowHelp(true); }
  }
  async function toggle() {
    setBusy(true);
    setError("");
    try {
      if (enabled) {
        await disablePush();
      } else {
        if (!publicKey || await Notification.requestPermission() !== "granted") throw new Error("请在系统或浏览器设置中允许通知");
        const worker = await navigator.serviceWorker.getRegistration();
        if (!worker?.active) throw new Error("应用尚未就绪，请刷新后再试");
        const device = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
        try { await register(device, true); } catch (reason) { await device.unsubscribe(); throw reason; }
      }
      setEnabled(!enabled);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "通知设置失败"); }
    finally { setBusy(false); }
  }
  return <section className="settingsSection" aria-label="设备与提醒">
    <header className="settingsSectionHeader"><h3>设备与提醒</h3><span>{location.protocol === "https:" ? "HTTPS 已连接" : "本机 / HTTP"}</span></header>
    <div className="settingsRow hostDiagnosticRow">
      <div><strong>添加到主屏幕</strong><small>{installed ? "已在独立窗口运行" : "从桌面直接打开管理台"}</small></div>
      {!installed && <button className="ghostButton" onClick={install}>{canInstall ? "安装应用" : "安装说明"}</button>}
    </div>
    {showHelp && <p className="deviceHint">iPhone：在 Safari 的分享菜单中选择「添加到主屏幕」。Android 或电脑：在浏览器菜单中选择「安装应用」或「添加到主屏幕」。请使用受信任的 HTTPS 地址。</p>}
    <div className="settingsRow hostDiagnosticRow">
      <div><strong>系统通知</strong><small>{!supported ? "请使用 HTTPS；iPhone 请先从主屏幕打开" : !publicKey ? "当前仅站内提醒，服务端未启用推送" : "任务结束、待审批及主机断线。不推送对话内容。"}</small></div>
      <button className="ghostButton" disabled={busy || !supported || (!publicKey && !enabled)} onClick={toggle}>{busy ? "处理中" : enabled ? "关闭通知" : "开启通知"}</button>
    </div>
    {error && <p className="deviceHint" role="alert">{error}</p>}
  </section>;
}

const CACHE_NAME = "codex-manage-app-shell-v4";
const SHELL = "/";
self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    const shell = await fetch(SHELL, { cache: "reload" });
    if (!shell.ok) throw new Error("Could not load app shell");
    const html = await shell.clone().text();
    const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"?]+\.(?:js|css))"/g)].map(match => match[1]);
    await cache.addAll([...new Set(assets)]);
    await cache.put(SHELL, shell);
    await self.skipWaiting();
  })());
});
self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith("codex-manage-app-shell-") && key !== CACHE_NAME) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});
self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || /^\/api(?:\/|$)/.test(url.pathname)) return;
  if (request.mode === "navigate") {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        const response = await fetch(request);
        if (response.ok && response.headers.get("content-type")?.includes("text/html")) await cache.put(SHELL, response.clone());
        return response;
      } catch { return await cache.match(SHELL) || Response.error(); }
    })());
  } else if (url.pathname.startsWith("/assets/") || url.pathname.startsWith("/branding/")) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);
      if (cached && url.pathname.startsWith("/assets/")) return cached;
      try {
        const response = await fetch(request);
        if (response.ok) await cache.put(request, response.clone());
        return response;
      } catch { return cached || Response.error(); }
    })());
  }
});
self.addEventListener("push", event => {
  const item = event.data?.json();
  const labels = { approval: "有请求等待处理", completed: "任务已完成", failed: "任务未完成", disconnected: "主机连接异常" };
  if (!item || !Object.hasOwn(labels, item.kind)) return;
  const path = item.sessionId ? `/${encodeURIComponent(item.sessionId)}?${new URLSearchParams({ host: item.hostId })}` : "/settings/hosts";
  event.waitUntil(self.registration.showNotification("Codex Manage", {
    body: labels[item.kind], tag: item.id, data: { path }
  }));
});
self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil((async () => {
    const target = new URL(event.notification.data?.path || "/tasks", self.location.origin);
    if (target.origin !== self.location.origin) return;
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const existing = windows.find(client => client.url === target.href);
    if (existing) return existing.focus();
    return self.clients.openWindow(target.href);
  })());
});

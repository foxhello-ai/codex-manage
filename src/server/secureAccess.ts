import type { FastifyInstance } from "fastify";
import { sendError } from "./httpErrors";

export function readSecureAccess(host: string, password: string, secret: string) {
  const origin = process.env.CODEX_WEB_PUBLIC_ORIGIN?.trim();
  const cert = process.env.CODEX_WEB_TLS_CERT?.trim();
  const key = process.env.CODEX_WEB_TLS_KEY?.trim();
  if (!origin && !cert && !key) return undefined;
  if (!origin || !origin.startsWith("https://") || new URL(origin).origin !== origin) {
    throw new Error("CODEX_WEB_PUBLIC_ORIGIN must be an HTTPS origin without a path or trailing slash");
  }
  if (!!cert !== !!key) throw new Error("Set both CODEX_WEB_TLS_CERT and CODEX_WEB_TLS_KEY");
  if (!cert && !["127.0.0.1", "::1"].includes(host)) throw new Error("HTTPS reverse proxy requires a loopback backend");
  if (password.trim().length < 16 || secret.trim().length < 32) throw new Error("Remote access needs a 16+ character password and 32+ character session secret");
  return { origin, cert, key };
}

export function registerSecureAccess(app: FastifyInstance, origin: string, proxy: boolean) {
  const host = new URL(origin).host;
  const logins = new Map<string, { count: number; end: number }>();
  app.addHook("onRequest", async (request, reply) => {
    const headers = request.headers;
    if (headers.host !== host || (headers["sec-fetch-site"] === "cross-site" && request.method !== "GET") || (proxy && headers["x-forwarded-proto"] !== "https") ||
        (headers.origin && headers.origin !== origin) || (headers.upgrade && headers.origin !== origin)) {
      return sendError(reply, 403, "UNTRUSTED_ORIGIN", "请从配置的 HTTPS 地址访问");
    }
    reply.header("Strict-Transport-Security", "max-age=86400").header("X-Content-Type-Options", "nosniff")
      .header("Content-Security-Policy", "frame-ancestors 'none'; base-uri 'self'; object-src 'none'")
      .header("Referrer-Policy", "same-origin");
    if (request.url.startsWith("/api/")) reply.header("Cache-Control", "no-store");
    if (!["/api/login", "/api/child-login"].includes(request.routeOptions.url ?? "") || request.method !== "POST") return;
    // Only trust the immediate loopback proxy's appended client address.
    const ip = proxy ? String(headers["x-forwarded-for"] ?? "").split(",").pop()!.trim() : request.ip;
    const now = Date.now();
    for (const [id, item] of logins) if (item.end <= now) logins.delete(id);
    const limit = logins.get(ip) ?? { count: 0, end: now + 60_000 };
    if (++limit.count > 12 || logins.size >= 10000) return sendError(reply, 429, "LOGIN_LIMIT", "登录过于频繁，请稍后再试");
    logins.set(ip, limit);
  });
}

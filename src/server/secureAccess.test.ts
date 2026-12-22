import Fastify from "fastify";
import cookie from "@fastify/cookie";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ownerIdentity, setAuthCookie } from "./auth/session";
import { registerActivityRoutes } from "./routes/activity";
import type { ActivityCenter } from "./services/ActivityCenter";
import { subscriptionSchema } from "./services/PushDelivery";
import { readSecureAccess, registerSecureAccess } from "./secureAccess";
import type { AppConfig } from "./config";

const origin = "https://manage.example.org";
const headers = { host: "manage.example.org", origin, "x-forwarded-proto": "https" };
const secret = "s".repeat(32);
afterEach(() => vi.unstubAllEnvs());

describe("remote browser access", () => {
  it("requires a single HTTPS origin, strong credentials and a local proxy or complete certificate pair", () => {
    vi.stubEnv("CODEX_WEB_TLS_KEY", undefined).stubEnv("CODEX_WEB_TLS_CERT", undefined).stubEnv("CODEX_WEB_PUBLIC_ORIGIN", origin);
    const access = (host = "127.0.0.1") => readSecureAccess(host, "p".repeat(16), secret);
    expect(access()?.origin).toBe(origin);
    expect(() => access("0.0.0.0")).toThrow(/loopback/);
    expect(() => readSecureAccess("127.0.0.1", "short", secret)).toThrow(/password/);
    vi.stubEnv("CODEX_WEB_TLS_CERT", "cert");
    expect(() => access()).toThrow(/both/);
    vi.stubEnv("CODEX_WEB_TLS_KEY", "key");
    expect(access("0.0.0.0")?.key).toBe("key");
    vi.stubEnv("CODEX_WEB_PUBLIC_ORIGIN", `${origin}/path`);
    expect(() => access()).toThrow(/HTTPS/);
  });

  it("enforces proxy, host and browser origin, secure cookies and login limits", async () => {
    const app = Fastify();
    registerSecureAccess(app, origin, true);
    await app.register(cookie, { secret });
    app.post("/api/login", async (_, reply) => {
      setAuthCookie(reply, { secureAccess: { origin } } as AppConfig);
      return { ok: true };
    });
    const login = (extra = {}) => app.inject({ method: "POST", url: "/api/login", headers: { ...headers, ...extra } });
    for (const extra of [{ host: "other" }, { origin: "null" }, { "x-forwarded-proto": "http" }]) {
      expect((await login(extra)).statusCode).toBe(403);
    }
    const first = await login();
    expect(first.statusCode).toBe(200);
    expect(first.headers["set-cookie"]).toMatch(/Secure/);
    expect(first.headers["cache-control"]).toBe("no-store");
    for (let i = 1; i < 12; i++) expect((await login()).statusCode).toBe(200);
    expect((await login()).statusCode).toBe(429);
    await app.close();
  });

  it("does not grant activity or device registration to child accounts or anonymous callers", async () => {
    const app = Fastify();
    app.addHook("preHandler", async request => {
      if (request.headers.role === "owner") request.authUser = ownerIdentity();
      if (request.headers.role === "child") request.authUser = { ...ownerIdentity(), role: "child" };
    });
    const snapshot = vi.fn().mockResolvedValue({ runs: [], notices: [] });
    registerActivityRoutes(app, { snapshot } as unknown as ActivityCenter);
    for (const role of ["child", "anonymous"]) {
      expect((await app.inject({ url: "/api/activity", headers: { role } })).statusCode).toBe(403);
      expect((await app.inject({ method: "POST", url: "/api/activity/push", headers: { role } })).statusCode).toBe(403);
    }
    expect(snapshot).not.toHaveBeenCalled();
    expect((await app.inject({ url: "/api/activity", headers: { role: "owner" } })).statusCode).toBe(200);
    await app.close();
  });

  it("restricts push requests to known browser endpoints", () => {
    const valid = (endpoint: string) => subscriptionSchema.safeParse({ endpoint, keys: { p256dh: "a".repeat(87), auth: "b".repeat(22) } }).success;
    expect(valid("https://web.push.apple.com/example")).toBe(true);
    for (const url of ["https://127.0.0.1/", "https://web.push.apple.com.example/", "https://fcm.googleapis.com@localhost/", "http://fcm.googleapis.com/"]) expect(valid(url)).toBe(false);
  });
});

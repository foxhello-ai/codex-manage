import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { sendError } from "../httpErrors";
import type { ActivityCenter } from "../services/ActivityCenter";
import { subscriptionSchema, type PushDelivery } from "../services/PushDelivery";

export function registerActivityRoutes(app: FastifyInstance, center: ActivityCenter, push?: PushDelivery) {
  app.get("/api/activity", async (request, reply) => {
    if (request.authUser?.role !== "owner") return sendError(reply, 403, "OWNER_REQUIRED", "仅主用户可查看跨主机任务");
    return reply.header("cache-control", "no-store").send(await center.snapshot());
  });
  app.post("/api/activity/push", { bodyLimit: 8192 }, async (request, reply) => {
    if (request.authUser?.role !== "owner") return sendError(reply, 403, "OWNER_REQUIRED", "仅主用户可订阅通知");
    if (!push) return sendError(reply, 503, "PUSH_DISABLED", "服务端未配置推送");
    const parsed = z.object({ enabled: z.boolean(), subscription: subscriptionSchema }).safeParse(request.body);
    if (!parsed.success) return sendError(reply, 400, "INVALID_SUBSCRIPTION", "不支持该浏览器的推送订阅");
    push.update(parsed.data.subscription, parsed.data.enabled);
    return { ok: true };
  });
}

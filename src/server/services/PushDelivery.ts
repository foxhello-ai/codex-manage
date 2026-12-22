import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import webpush, { type PushSubscription } from "web-push";
import { z } from "zod";
import type { ActivityNotice } from "../../shared/models";

// Subscriptions come from a browser. Do not turn their endpoints into arbitrary server-side requests.
const endpoint = z.string().max(4096).refine(value => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.port && !url.username && !url.password && !url.hash &&
      ["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com", "wns.windows.com"].includes(url.hostname);
  } catch { return false; }
});
export const subscriptionSchema = z.object({ endpoint, keys: z.object({
  p256dh: z.string().regex(/^[A-Za-z0-9_-]{87}$/), auth: z.string().regex(/^[A-Za-z0-9_-]{22}$/)
}) });
type PushState = { vapid: { publicKey: string; privateKey: string }; devices: Array<PushSubscription & { expires: number }> };

export class PushDelivery {
  private state: PushState;
  get publicKey() { return this.state.vapid.publicKey; }

  constructor(private file: string, private subject: string) {
    if (!/^mailto:[^\s@]+@[^\s@]+$/.test(subject)) throw new Error("CODEX_WEB_PUSH_SUBJECT must be a mailto: contact");
    if (existsSync(file)) {
      this.state = JSON.parse(readFileSync(file, "utf8"));
      for (const device of this.state.devices) subscriptionSchema.parse(device);
    } else {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      this.state = { vapid: webpush.generateVAPIDKeys(), devices: [] };
      this.save();
    }
  }

  private save() {
    const tmp = `${this.file}.${randomUUID()}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.state), { mode: 0o600, flag: "wx" });
    renameSync(tmp, this.file);
  }

  update(subscription: PushSubscription, enabled: boolean) {
    const devices = this.state.devices.filter(d => d.endpoint !== subscription.endpoint && d.expires > Date.now());
    if (enabled) devices.push({ ...subscription, expires: Date.now() + 7 * 86400_000 });
    this.state.devices = devices.slice(-32);
    this.save();
  }

  async deliver(notice: ActivityNotice) {
    await Promise.all(this.state.devices.filter(d => d.expires > Date.now()).map(async device => {
      try {
        await webpush.sendNotification(device, JSON.stringify(notice), {
          TTL: 900, timeout: 10000, vapidDetails: { ...this.state.vapid, subject: this.subject }
        });
      } catch (error) {
        const code = (error as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) this.update(device, false);
        else console.warn("Web Push delivery failed", code ?? "network error");
      }
    }));
  }
}

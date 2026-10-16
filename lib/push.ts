import webpush from "web-push";
import { getDb } from "./db";

/**
 * 「なぜ」や返りが届いた時の通知(Web Push)。VAPID の鍵が無ければ、静かに何もしない。
 * 鍵は fly secrets の VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY(my-todo と同じ作り)
 */
export interface PushPayload {
  title: string;
  body: string;
  /** 通知を押すと開く道 */
  url?: string;
  /** 同じ tag の通知は上書きされる */
  tag?: string;
}

let configured: boolean | null = null;

export function pushEnabled(): boolean {
  if (configured === null) {
    const pub = process.env.VAPID_PUBLIC_KEY;
    const priv = process.env.VAPID_PRIVATE_KEY;
    configured = false;
    if (pub && priv) {
      try {
        webpush.setVapidDetails(process.env.VAPID_SUBJECT ?? "mailto:admin@example.com", pub, priv);
        configured = true;
      } catch (err) {
        console.error("push: VAPID の鍵が正しくないので、通知を止めます:", err);
      }
    }
  }
  return configured;
}

export function vapidPublicKey(): string | null {
  return pushEnabled() ? (process.env.VAPID_PUBLIC_KEY ?? null) : null;
}

export function saveSubscription(endpoint: string, p256dh: string, auth: string): void {
  getDb()
    .prepare("INSERT INTO push_subscriptions (endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth")
    .run(endpoint, p256dh, auth, new Date().toISOString());
}

export function deleteSubscription(endpoint: string): void {
  getDb().prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").run(endpoint);
}

/** 全部の端末に送る。失効した購読(404/410)は消す。届けた数を返す */
export async function sendPushToAll(payload: PushPayload): Promise<number> {
  if (!pushEnabled()) return 0;
  const subs = getDb().prepare("SELECT endpoint, p256dh, auth FROM push_subscriptions").all() as { endpoint: string; p256dh: string; auth: string }[];
  let sent = 0;
  for (const s of subs) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload));
      sent += 1;
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) deleteSubscription(s.endpoint);
    }
  }
  return sent;
}

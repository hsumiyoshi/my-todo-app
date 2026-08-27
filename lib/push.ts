import webpush from "web-push";
import { desc, eq } from "drizzle-orm";
import { getDb } from "./db";
import { pushSubscriptions, type PushSubscriptionRow } from "./schema";

export interface PushPayload {
  title: string;
  body: string;
  /** 通知タップで開くパス */
  url?: string;
  /** 同じtagの通知は上書きされる */
  tag?: string;
}

let vapidConfigured: boolean | null = null;

/** VAPID鍵が設定されているか。未設定ならプッシュ機能は静かに無効化する */
export function pushEnabled(): boolean {
  if (vapidConfigured === null) {
    const pub = process.env.VAPID_PUBLIC_KEY;
    const priv = process.env.VAPID_PRIVATE_KEY;
    if (pub && priv) {
      try {
        webpush.setVapidDetails(process.env.VAPID_SUBJECT ?? "mailto:admin@example.com", pub, priv);
        vapidConfigured = true;
      } catch (err) {
        console.error("push: invalid VAPID keys, push disabled:", err);
        vapidConfigured = false;
      }
    } else {
      vapidConfigured = false;
    }
  }
  return vapidConfigured;
}

export function vapidPublicKey(): string | null {
  return pushEnabled() ? (process.env.VAPID_PUBLIC_KEY ?? null) : null;
}

export function saveSubscription(endpoint: string, p256dh: string, auth: string): void {
  const db = getDb();
  db.delete(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpoint)).run();
  db.insert(pushSubscriptions)
    .values({ endpoint, p256dh, auth, createdAt: new Date().toISOString() })
    .run();
}

export function deleteSubscription(endpoint: string): void {
  getDb().delete(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpoint)).run();
}

export function listSubscriptions(): PushSubscriptionRow[] {
  return getDb().select().from(pushSubscriptions).orderBy(desc(pushSubscriptions.id)).all();
}

/**
 * 全購読ブラウザへプッシュ送信。失効した購読(404/410)は削除する。
 * 戻り値は送信成功数。
 */
export async function sendPushToAll(payload: PushPayload): Promise<number> {
  if (!pushEnabled()) return 0;
  const subs = listSubscriptions();
  let sent = 0;
  for (const sub of subs) {
    try {
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        JSON.stringify(payload)
      );
      sent += 1;
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) {
        deleteSubscription(sub.endpoint);
      }
      // それ以外の失敗は握りつぶす(通知はベストエフォート)
    }
  }
  return sent;
}

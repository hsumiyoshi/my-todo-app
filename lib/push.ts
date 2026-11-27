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
  /** 押すまで消えない通知にする(急ぎの知らせ。#877)。端末が対応している時だけ効く */
  sticky?: boolean;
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

/** 届け先の上限(漏れた鍵などで、届け先を大量に足されないように) */
export const MAX_SUBSCRIPTIONS = 10;

/** ブラウザの通知の届け先として知られた所(#329)。ほかの宛先へは送らない(内側の網へ送らせない) */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^web\.push\.apple\.com$/, /\.push\.apple\.com$/, /\.notify\.windows\.com$/];

/** 届け先を足せない理由(足せるなら null) */
export function subscriptionError(endpoint: string, count: number): string | null {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return "届け先の URL が読めません";
  }
  if (url.protocol !== "https:" || url.port) return "届け先は https の既定のポートだけ使えます";
  if (!PUSH_HOSTS.some((re) => re.test(url.hostname))) return "ブラウザの通知の届け先ではありません";
  if (count >= MAX_SUBSCRIPTIONS) return `届け先は${MAX_SUBSCRIPTIONS}か所までです。「守り」の画面で古い届け先を外してください`;
  return null;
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
 * 通知の種類の名前(#359)。tag の末尾のタスクの番号・質問の番号を外す(ai-dispatch-<id> → push-ai-dispatch)。
 * 画面の行き来の記録で、どの通知から開いたかを数える
 */
export function pushSource(tag: string | undefined): string {
  const base = (tag ?? "")
    .toLowerCase()
    .replace(/-(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d+)$/, "")
    .replace(/[^a-z0-9_-]/g, "")
    .slice(0, 40);
  return `push-${base || "other"}`;
}

/** 通知を押した時に開く道に、通知の種類(src)を付ける。画面が記録した後に外す(components/PageLog.tsx) */
export function withPushSource(url: string, tag: string | undefined): string {
  const [path, hash] = url.split("#", 2);
  const joined = `${path}${path.includes("?") ? "&" : "?"}src=${pushSource(tag)}`;
  return hash === undefined ? joined : `${joined}#${hash}`;
}

/**
 * 全購読ブラウザへプッシュ送信。失効した購読(404/410)は削除する。
 * 戻り値は送信成功数。
 */
export async function sendPushToAll(payload: PushPayload): Promise<number> {
  if (!pushEnabled()) return 0;
  payload = { ...payload, url: withPushSource(payload.url ?? "/", payload.tag) };
  const subs = listSubscriptions();
  let sent = 0;
  for (const sub of subs) {
    try {
      // 遅い届け先で、ほかの通知と毎時の処理を止めない(#329)
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        JSON.stringify(payload),
        { timeout: 10_000 }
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

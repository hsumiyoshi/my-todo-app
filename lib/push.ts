import webpush from "web-push";
import { desc, eq, sql } from "drizzle-orm";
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

/**
 * 届け先を足す。同じ届け先が来たら、鍵だけ新しくし、足した日と届いた記録は残す(#1122)。
 * アプリを開くたびに、端末が自分の届け先を送り直す(サーバーから消えた届け先を戻すため)。毎回足し直すと「〜から」が毎日変わる
 */
export function saveSubscription(endpoint: string, p256dh: string, auth: string): "added" | "kept" {
  const db = getDb();
  const had = db.select({ id: pushSubscriptions.id }).from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpoint)).get();
  if (had) {
    db.update(pushSubscriptions).set({ p256dh, auth }).where(eq(pushSubscriptions.endpoint, endpoint)).run();
    return "kept";
  }
  db.insert(pushSubscriptions)
    .values({ endpoint, p256dh, auth, createdAt: new Date().toISOString() })
    .run();
  return "added";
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

/** 届け先の URL の、送り先の名前(web.push.apple.com など)。URL の後ろの鍵は出さない */
export function pushHost(endpoint: string): string {
  try {
    return new URL(endpoint).host;
  } catch {
    return "(読めない届け先)";
  }
}

/** 最後に外した届け先(#1122)。届け先が無効になったと言われて外した時に残す。外した後は表に無いので、ここで見る */
export const META_LAST_REMOVED = "push.lastRemoved";
export interface RemovedPush {
  at: string;
  host: string;
  status: number;
}
export function lastRemovedPush(): RemovedPush | null {
  const raw = getDb().get<{ value: string } | undefined>(sql`SELECT value FROM meta WHERE key = ${META_LAST_REMOVED}`)?.value;
  if (!raw) return null;
  try {
    return JSON.parse(raw) as RemovedPush;
  } catch {
    return null;
  }
}

/** 送れなかった理由を、ふつうの言葉にする(「守り」の画面と、試しに送った時に出す) */
export function deliveryErrorText(code: string | number | null | undefined): string {
  switch (String(code ?? "")) {
    case "403":
      return "送る側の鍵を、届け先が受け付けませんでした(403)";
    case "404":
    case "410":
      return `届け先が無効になっていました(${code})。端末で通知を入れ直してください`;
    case "413":
      return "通知の中身が大きすぎました(413)";
    case "429":
      return "送りすぎで、届け先が一時的に断りました(429)";
    case "network":
      return "届け先につながりませんでした";
    default:
      return code ? `届け先が断りました(${code})` : "";
  }
}

export interface PushResult {
  id: number;
  host: string;
  ok: boolean;
  /** 断られた時の番号。つながらなかった時は null */
  status: number | null;
  /** 無効になったので、届け先を外した */
  removed: boolean;
}

/**
 * 全部の届け先へ送り、届け先ごとの結果を返す(#1122)。
 * 届いた・断られた時刻と理由を、届け先ごとに残す(前は送った数だけを返し、どこにも残らなかった)。
 * 無効になった届け先(404/410)は外し、外した事を META_LAST_REMOVED に残す
 */
export async function sendPushDetailed(payload: PushPayload, now: () => Date = () => new Date()): Promise<PushResult[]> {
  if (!pushEnabled()) return [];
  payload = { ...payload, url: withPushSource(payload.url ?? "/", payload.tag) };
  const db = getDb();
  const results: PushResult[] = [];
  for (const sub of listSubscriptions()) {
    const host = pushHost(sub.endpoint);
    try {
      // 遅い届け先で、ほかの通知と毎時の処理を止めない(#329)
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        JSON.stringify(payload),
        { timeout: 10_000 }
      );
      db.update(pushSubscriptions).set({ lastOkAt: now().toISOString() }).where(eq(pushSubscriptions.id, sub.id)).run();
      results.push({ id: sub.id, host, ok: true, status: null, removed: false });
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode ?? null;
      const removed = status === 404 || status === 410;
      if (removed) {
        deleteSubscription(sub.endpoint);
        const note: RemovedPush = { at: now().toISOString(), host, status: status! };
        db.run(sql`INSERT INTO meta (key, value) VALUES (${META_LAST_REMOVED}, ${JSON.stringify(note)}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
      } else {
        db.update(pushSubscriptions)
          .set({ lastFailAt: now().toISOString(), lastError: status === null ? "network" : String(status) })
          .where(eq(pushSubscriptions.id, sub.id))
          .run();
      }
      results.push({ id: sub.id, host, ok: false, status, removed });
    }
  }
  return results;
}

/**
 * 全購読ブラウザへプッシュ送信。戻り値は、届けられた数(0 なら、どこにも届いていない)
 */
export async function sendPushToAll(payload: PushPayload): Promise<number> {
  return (await sendPushDetailed(payload)).filter((r) => r.ok).length;
}

/**
 * #1122: 通知がスマホに届かない。送った事だけを数え、届いたかを見ていなかった。
 * - 届け先ごとに、最後に届いた・断られた時刻と理由を残す(lib/push.ts の sendPushDetailed)
 * - 無効になって外した届け先を、外した後も見られるように残す
 * - どこにも届かなかった通知を数える(push_log の nobody)
 * - 端末が自分の届け先を送り直しても、足した日を変えず、上限に自分を数えない
 * - 試しに送るのは人間だけ
 */
import "./setup";
import webpush from "web-push";
// 送る鍵は、lib を読む前に置く(pushEnabled は最初の呼び出しで鍵を読む)
const keys = webpush.generateVAPIDKeys();
process.env.VAPID_PUBLIC_KEY = keys.publicKey;
process.env.VAPID_PRIVATE_KEY = keys.privateKey;
process.env.VAPID_SUBJECT = "mailto:test@example.com";

import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { issueSession, SESSION_COOKIE } from "../lib/auth";
import {
  deliveryErrorText,
  lastRemovedPush,
  listSubscriptions,
  MAX_SUBSCRIPTIONS,
  saveSubscription,
  sendPushDetailed,
  sendPushToAll,
} from "../lib/push";
import { pushCounts, sendAlertNow, setPushTransport } from "../lib/pushQueue";
import { POST as subscribeRoute } from "../app/api/push/subscribe/route";
import { POST as testRoute } from "../app/api/push/test/route";
import { getDb } from "../lib/db";
import { sql } from "drizzle-orm";

const apple = (name: string) => `https://web.push.apple.com/${name}`;
const google = (name: string) => `https://fcm.googleapis.com/fcm/send/${name}`;
const clear = () => getDb().run(sql`DELETE FROM push_subscriptions`);

/** 届け先の名前で、届け先の答えを決める(本当の送り先には送らない) */
const realSend = webpush.sendNotification;
function stubSend() {
  const sent: string[] = [];
  (webpush as unknown as { sendNotification: unknown }).sendNotification = async (sub: { endpoint: string }) => {
    sent.push(sub.endpoint);
    if (sub.endpoint.includes("gone")) throw Object.assign(new Error("gone"), { statusCode: 410 });
    if (sub.endpoint.includes("badkey")) throw Object.assign(new Error("bad jwt"), { statusCode: 403 });
    if (sub.endpoint.includes("offline")) throw new Error("ECONNRESET");
    return { statusCode: 201 };
  };
  return sent;
}
function restoreSend() {
  (webpush as unknown as { sendNotification: unknown }).sendNotification = realSend;
}

test("届け先ごとに、届いた・断られた時刻と理由を残す", async () => {
  clear();
  stubSend();
  try {
    saveSubscription(apple("ok"), "p", "a");
    saveSubscription(google("badkey"), "p", "a");
    saveSubscription(google("offline"), "p", "a");
    const now = new Date("2031-03-15T01:00:00Z");
    const results = await sendPushDetailed({ title: "t", body: "b" }, () => now);
    const byHost = (name: string) => results.find((r) => listSubscriptions().find((s) => s.id === r.id)?.endpoint.includes(name));
    assert.equal(results.length, 3);
    assert.deepEqual(
      results.map((r) => r.ok).sort(),
      [false, false, true]
    );
    assert.equal(byHost("badkey")?.status, 403);
    assert.equal(byHost("offline")?.status, null, "つながらなかった時は番号が無い");
    const rows = listSubscriptions();
    const row = (name: string) => rows.find((s) => s.endpoint.includes(name))!;
    assert.equal(row("ok").lastOkAt, now.toISOString());
    assert.equal(row("ok").lastFailAt, null);
    assert.equal(row("badkey").lastFailAt, now.toISOString());
    assert.equal(row("badkey").lastError, "403");
    assert.equal(row("badkey").lastOkAt, null, "断られた届け先は、届いた事にしない");
    assert.equal(row("offline").lastError, "network");
  } finally {
    restoreSend();
  }
});

test("無効になった届け先は外し、外した事を残す。届いた数は、届いた所だけ", async () => {
  clear();
  stubSend();
  try {
    saveSubscription(apple("gone"), "p", "a");
    saveSubscription(google("ok"), "p", "a");
    const n = await sendPushToAll({ title: "t", body: "b" });
    assert.equal(n, 1, "届いたのは1か所");
    assert.equal(listSubscriptions().length, 1, "無効な届け先は外す");
    const removed = lastRemovedPush();
    assert.equal(removed?.host, "web.push.apple.com", "外した届け先の、送り先の名前を残す(URL の鍵は残さない)");
    assert.equal(removed?.status, 410);
    // どこにも届かない時は 0
    clear();
    saveSubscription(google("badkey"), "p", "a");
    assert.equal(await sendPushToAll({ title: "t", body: "b" }), 0);
  } finally {
    restoreSend();
  }
});

test("送り直しでは、足した日と届いた記録を変えない", async () => {
  clear();
  stubSend();
  try {
    assert.equal(saveSubscription(apple("ok"), "p1", "a1"), "added");
    const first = listSubscriptions()[0];
    await sendPushDetailed({ title: "t", body: "b" });
    await new Promise((ok) => setTimeout(ok, 5));
    assert.equal(saveSubscription(apple("ok"), "p2", "a2"), "kept");
    const again = listSubscriptions();
    assert.equal(again.length, 1);
    assert.equal(again[0].createdAt, first.createdAt, "足した日は最初の日のまま");
    assert.ok(again[0].lastOkAt, "届いた記録は残す");
    assert.equal(again[0].p256dh, "p2", "鍵は新しくする");
  } finally {
    restoreSend();
  }
});

const human = () => ({ origin: "http://localhost", cookie: `${SESSION_COOKIE}=${issueSession()}`, "content-type": "application/json" });
const subscribe = (endpoint: string, headers: Record<string, string>) =>
  subscribeRoute(new NextRequest("http://localhost/api/push/subscribe", { method: "POST", headers, body: JSON.stringify({ endpoint, keys: { p256dh: "p", auth: "a" } }) }));

test("上限いっぱいでも、もうある届け先の送り直しは断らない。新しい届け先は断る", async () => {
  clear();
  for (let i = 0; i < MAX_SUBSCRIPTIONS; i++) saveSubscription(google(`d${i}`), "p", "a");
  const resend = await subscribe(google("d3"), human());
  assert.equal(resend.status, 200);
  assert.equal((await resend.json()).result, "kept");
  const extra = await subscribe(google("d-new"), human());
  assert.equal(extra.status, 400);
  assert.equal(listSubscriptions().length, MAX_SUBSCRIPTIONS);
});

test("試しに送るのは人間だけ。届け先ごとの結果を、ふつうの言葉で返す", async () => {
  clear();
  stubSend();
  process.env.API_TOKEN = "push-1122";
  try {
    saveSubscription(apple("ok"), "p", "a");
    saveSubscription(google("badkey"), "p", "a");
    const ai = await testRoute(
      new NextRequest("http://localhost/api/push/test", { method: "POST", headers: { authorization: "Bearer push-1122", "x-actor-id": "claude-code:app-dev" } })
    );
    assert.equal(ai.status, 403, "AI は人間の端末へ通知を鳴らせない");
    const res = await testRoute(new NextRequest("http://localhost/api/push/test", { method: "POST", headers: human() }));
    assert.equal(res.status, 200);
    const body = (await res.json()) as { results: { host: string; ok: boolean; text: string }[] };
    const appleRow = body.results.find((r) => r.host === "web.push.apple.com");
    const googleRow = body.results.find((r) => r.host === "fcm.googleapis.com");
    assert.equal(appleRow?.ok, true);
    assert.equal(appleRow?.text, "届け先が受け取りました");
    assert.equal(googleRow?.ok, false);
    assert.match(googleRow?.text ?? "", /403/);
    assert.ok(!JSON.stringify(body).includes("badkey"), "届け先の URL(鍵の入った所)は返さない");
  } finally {
    delete process.env.API_TOKEN;
    restoreSend();
  }
});

test("送ったのに、どこにも届かなかった通知を数える", async () => {
  const now = new Date("2031-03-20T03:00:00Z");
  setPushTransport({ enabled: () => true, send: async () => 0 });
  try {
    await sendAlertNow({ title: "t", body: "b" }, now);
    assert.equal(pushCounts(7, now).undelivered, 1);
    assert.equal(pushCounts(7, now).pushes, 1, "送った数は、今までどおり数える");
    setPushTransport({ enabled: () => true, send: async () => 1 });
    await sendAlertNow({ title: "t", body: "b" }, now);
    assert.equal(pushCounts(7, now).undelivered, 1, "届いた時は数えない");
    setPushTransport({ enabled: () => true, send: async () => Promise.reject(new Error("boom")) });
    await sendAlertNow({ title: "t", body: "b" }, now);
    assert.equal(pushCounts(7, now).undelivered, 2, "送る途中で失敗した時も、届かなかったと数える");
  } finally {
    setPushTransport(null);
  }
});

test("断られた理由を、ふつうの言葉にする", () => {
  assert.match(deliveryErrorText(410), /無効/);
  assert.match(deliveryErrorText("404"), /無効/);
  assert.match(deliveryErrorText(403), /鍵/);
  assert.match(deliveryErrorText(429), /送りすぎ/);
  assert.match(deliveryErrorText("network"), /つながりません/);
  assert.match(deliveryErrorText(500), /500/);
  assert.equal(deliveryErrorText(null), "");
});

test("#1261: クローンの答え(actor clone)で、委任の「待機中」をプッシュしない。AI の操作では送る", async () => {
  clear();
  const { createTask } = await import("../lib/tasks");
  const { dispatchAiTask } = await import("../lib/dispatch");
  const task = createTask({ title: "PU1261 クローンの答えの後", status: "todo", assigneeType: "ai", assigneeId: "claude-code:haruki" }, "human");
  // 作った時の呼び出し(system)が残す記録を消してから比べる
  await new Promise((r) => setTimeout(r, 20));
  const logged = () => getDb().all(sql`SELECT 1 AS n FROM notification_log WHERE kind = 'ai_dispatch' AND task_id = ${task.id}`).length;
  getDb().run(sql`DELETE FROM notification_log WHERE task_id = ${task.id}`);
  await dispatchAiTask(task, "clone");
  assert.equal(logged(), 0);
  await dispatchAiTask(task, "ai:claude-code:haruki");
  assert.equal(logged(), 1);
});

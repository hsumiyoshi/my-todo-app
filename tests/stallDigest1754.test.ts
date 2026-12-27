/**
 * 秘書の朝の報告(#1754)は、朝7時のまとめの通知の先頭に1行で入る。通知の数は増えない。
 * 通知の鍵は最初の1回で読むので、ほかのテストと分けたファイルに置く。本当の送り先には送らない
 */
import "./setup";
import webpush from "web-push";
const keys = webpush.generateVAPIDKeys();
process.env.VAPID_PUBLIC_KEY = keys.publicKey;
process.env.VAPID_PRIVATE_KEY = keys.privateKey;
process.env.VAPID_SUBJECT = "mailto:test@example.com";

import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { createTask } from "../lib/tasks";
import { saveSubscription } from "../lib/push";
import { runReminderJob } from "../lib/reminderJob";
import { savePlainReport } from "../lib/chief/stallReport";

test("朝7時のまとめの先頭に、きょう聞く事を1行で入れる。通知は1つのまま", async () => {
  // サーバーの時計と東京の時計の、どちらでも7時より後で、同じ日になる時刻
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-20T09:00:00Z") });
  const sent: { title: string; body: string }[] = [];
  const real = webpush.sendNotification;
  (webpush as unknown as { sendNotification: unknown }).sendNotification = async (_sub: unknown, payload: string) => {
    sent.push(JSON.parse(payload));
    return { statusCode: 201 };
  };
  try {
    saveSubscription("https://web.push.apple.com/stall1754", "p", "a");
    const t = createTask({ title: "棚の高さを決める", status: "todo", assigneeType: "human", dueDate: "2026-12-18" }, "human");
    assert.equal(savePlainReport("覚え"), true);
    await runReminderJob();
    const digest = sent.filter((s) => s.title === "今日のリマインド");
    assert.equal(digest.length, 1);
    assert.equal(digest[0].body.split("\n")[0], `🧭 秘書から、きょう聞く事 1件: #${t.seq} 棚の高さを決める`);
    assert.ok(!sent.some((s) => s !== digest[0] && s.body.includes("きょう聞く事")));
  } finally {
    (webpush as unknown as { sendNotification: unknown }).sendNotification = real;
    mock.timers.reset();
  }
});

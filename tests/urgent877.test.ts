/**
 * #877: 急ぎの知らせ。事業AI の取引の知らせ(コメント)が、通知のまとめと「見た」の判定で人間に届かなかった。
 * - 端末へは、まとめず、画面を見ている最中でも、すぐ送る
 * - 画面の帯に出し、人間が「見た」を押すまで残す
 * - AI 1つにつき、直近24時間に5件まで
 * - タスクの履歴に残すが、人間のコメントへの返事には数えない
 */
import "./setup";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { addComment, createTask, deleteTask, getTask, humanAwaitsReply } from "../lib/tasks";
import { sessionView } from "../lib/aiView";
import { markHumanSeen, resetHumanSeen } from "../lib/humanSeen";
import type { PushPayload } from "../lib/push";
import { notifyHuman, setPushTransport } from "../lib/pushQueue";
import { ALERT_LIMIT, alertsInWindow, markAlertSeen, raiseAlert, unseenAlerts } from "../lib/urgent";

const AI = "ai:claude-code:u877";
const AI2 = "ai:claude-code:u877b";
const sent: PushPayload[] = [];
const flush = () => new Promise((r) => setTimeout(r, 20));

before(() => setPushTransport({ enabled: () => true, send: async (p) => (sent.push(p), 1) }));
after(() => {
  setPushTransport(null);
  resetHumanSeen();
});

const task = (title: string) => createTask({ title, status: "todo", assigneeType: "ai", assigneeId: "claude-code:u877" }, "human");

test("急ぎの知らせは、すぐ端末へ届く。画面を見ている最中も、直前に返信の通知を送った後も", async () => {
  const t = task("U877 取引の見張り");
  // 画面を開いて操作している最中(返信なら持たれて、見た事にされる)
  markHumanSeen(Date.now(), true);
  sent.length = 0;
  await notifyHuman("reply", { title: "返信", body: "b", url: "/", tag: `reply-${t.id}` });
  const { alert, remaining } = raiseAlert(t.id, "損の線まで残り20ドルです\n今の含み損と、線の値を書きます", AI);
  await flush();
  assert.equal(remaining, ALERT_LIMIT - 1);
  const push = sent.find((p) => p.tag === `alert-${alert.id}`);
  assert.ok(push, "急ぎの知らせは、まとめず・持たずに送る");
  assert.match(push.title, /^🚨 急ぎ/);
  assert.match(push.body, /^#\d+ U877 取引の見張り\n損の線まで残り20ドルです$/, "本文は1行目だけ");
  assert.equal(push.sticky, true);
  assert.equal(sent.filter((p) => p.tag?.startsWith("reply-")).length, 0, "返信の方は、見ている最中なので持つ(今までどおり)");
  const logged = getDb().get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM push_log WHERE kind = 'alert' AND outcome = 'sent'`)!.n;
  assert.ok(logged >= 1, "送った事を数の記録に残す");
  resetHumanSeen();
});

test("知らせはタスクの履歴に残るが、人間のコメントへの返事には数えない", () => {
  const t = task("U877 返事に数えない");
  addComment(t.id, "単位は円?", "human");
  raiseAlert(t.id, "線を越えました", AI);
  assert.equal(humanAwaitsReply(t.id), true);
  assert.ok(sessionView(AI as never).buckets.needsResponse.some((v) => v.id === t.id), "人間の問いは、未応答に残る");
  const rows = getDb().all<{ detail: string }>(sql`SELECT detail FROM activity_log WHERE task_id = ${t.id} AND actor = ${AI} AND action = 'comment'`);
  assert.equal(rows.length, 1);
  assert.deepEqual(JSON.parse(rows[0].detail), { text: "🚨 急ぎの知らせ: 線を越えました", kind: "note" });
});

test("帯: 人間が「見た」を押すまで出る。押せるのは人間だけ。消したタスクの物は出さない", () => {
  const t = task("U877 帯");
  const a = raiseAlert(t.id, "一つめ", AI2).alert;
  const b = raiseAlert(t.id, "二つめ", AI2).alert;
  const ids = () => unseenAlerts().map((x) => x.id);
  assert.deepEqual(ids().slice(0, 2), [b.id, a.id], "新しい順");
  assert.equal(unseenAlerts().find((x) => x.id === a.id)?.taskSeq, getTask(t.id)!.seq);
  assert.throws(() => markAlertSeen(a.id, AI2 as never), /人間/);
  assert.equal(markAlertSeen(a.id, "human"), true);
  assert.equal(markAlertSeen(a.id, "human"), false, "2度目は何もしない");
  assert.ok(!ids().includes(a.id) && ids().includes(b.id));
  const gone = task("U877 消す");
  const c = raiseAlert(gone.id, "消すタスク", AI2).alert;
  deleteTask(gone.id, "human");
  assert.ok(!ids().includes(c.id));
});

test("数の上限: AI 1つにつき、直近24時間に5件まで。ほかのAIと、24時間の後は出せる", () => {
  const me = "ai:claude-code:u877limit";
  const t = task("U877 上限");
  const now = new Date("2031-05-01T00:00:00Z");
  for (let i = 0; i < ALERT_LIMIT; i++) raiseAlert(t.id, `知らせ${i}`, me, new Date(now.getTime() + i * 60_000));
  assert.equal(alertsInWindow(me, new Date(now.getTime() + 10 * 60_000)), ALERT_LIMIT);
  assert.throws(() => raiseAlert(t.id, "6件目", me, new Date(now.getTime() + 10 * 60_000)), /24時間に5件まで.*add_comment/);
  assert.ok(raiseAlert(t.id, "ほかのAI", "ai:claude-code:u877other", new Date(now.getTime() + 10 * 60_000)));
  // 最初の1件から24時間たつと、1件ぶん空く
  const later = new Date(now.getTime() + 24 * 60 * 60_000 + 30_000);
  assert.equal(raiseAlert(t.id, "翌日", me, later).remaining, 0);
});

test("出せるのはAIだけ。本文が要る。無いタスクには出せない", () => {
  const t = task("U877 入力");
  assert.throws(() => raiseAlert(t.id, "人間から", "human"), /AI が出します/);
  assert.throws(() => raiseAlert(t.id, "  ", AI), /text is required/);
  assert.throws(() => raiseAlert(t.id, 123, AI), /文字列/);
  assert.throws(() => raiseAlert("no-such-task", "x", AI), /見つかりません/);
});

/**
 * 通知の出し方(#646)。アプリで見た物は送らない・報告と返信は30分ごとにまとめる。夜も、昼と同じに送る。
 * 決まり(lib/pushPolicy.ts)と、持っておく仕組み(lib/pushQueue.ts)を確かめる
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { addComment, completeTask, createTask } from "../lib/tasks";
import { askQuestion } from "../lib/questions";
import { NextRequest } from "next/server";
import { authenticateApi, issueSession, SESSION_COOKIE } from "../lib/auth";
import { humanSeenState, markHumanSeen, resetHumanSeen } from "../lib/humanSeen";
import type { PushPayload } from "../lib/push";
import {
  ACTIVE_RECHECK_MIN,
  ACTIVE_WINDOW_SEC,
  BUNDLE_MIN,
  BUNDLE_TAG,
  bundleText,
  countsLabel,
  decide,
  dueAtFor,
  IDLE_MIN,
  isWatching,
  nextCheckMs,
  planFlush,
  sawAfter,
  type PendingPush,
  type PolicyState,
} from "../lib/pushPolicy";
import { flushDuePushes, nextTimerMs, notifyHuman, pendingPushes, prunePushLog, pushCounts, setPushTransport } from "../lib/pushQueue";
import { computeStats } from "../lib/stats";

const MIN = 60_000;
/** その日の、その時刻(サーバーの時刻) */
const at = (h: number, m = 0, day = 15) => new Date(2031, 2, day, h, m, 0);

// ---- 決まり(台帳を読まない) ----

test("出来事が起きた時: 画面を見ている最中は持つ → 質問はすぐ → 報告と返信は30分に1通", () => {
  const now = at(14).getTime();
  const base: PolicyState = { nowMs: now, watching: false, lastBundleMs: null, pendingBundle: false };
  // 質問も、初めの報告・返信も、すぐ送る
  assert.deepEqual((["question", "report", "reply"] as const).map((k) => decide(k, base)), ["send", "send", "send"]);
  // 人間が画面を見ている最中は、質問も持つ
  const active = { ...base, watching: true };
  assert.deepEqual((["question", "report"] as const).map((k) => decide(k, active)), ["hold-active", "hold-active"]);
  // 報告と返信は、直前30分に送っていれば持つ。質問は、その間もすぐ送る
  const justSent = { ...base, lastBundleMs: now - (BUNDLE_MIN * MIN - 1) };
  assert.deepEqual((["question", "report", "reply"] as const).map((k) => decide(k, justSent)), ["send", "hold-bundle", "hold-bundle"]);
  assert.equal(decide("report", { ...base, lastBundleMs: now - BUNDLE_MIN * MIN }), "send", "ちょうど30分たてば送る");
  // 先に持っている物があれば、後から来た物も持つ(順を入れ替えない)。質問は関係しない
  assert.deepEqual((["question", "report"] as const).map((k) => decide(k, { ...base, pendingBundle: true })), ["send", "hold-bundle"]);
});

test("画面を見ているか: 読み直しが続いていて、最後の操作から10分以内。開いたまま離れた画面は、見ていないとする", () => {
  const now = at(14).getTime();
  const SEC = 1000;
  // 直前90秒に読みに来ていて、最後の操作が10分以内なら、見ている
  assert.equal(isWatching(now, now - ACTIVE_WINDOW_SEC * SEC, now - IDLE_MIN * MIN), true);
  assert.equal(isWatching(now, now - 5 * SEC, now - 5 * SEC), true);
  // 読み直しが止まった(画面を閉じた・裏に回した)
  assert.equal(isWatching(now, now - ACTIVE_WINDOW_SEC * SEC - 1, now - MIN), false);
  // 読み直しは続いているが、最後の操作から10分を過ぎた(PC で開いたまま席を離れた)
  assert.equal(isWatching(now, now - 5 * SEC, now - IDLE_MIN * MIN - 1), false);
  // 覚えが無い(サーバーを作り直した直後)。見ていないとして、送る側に倒す
  assert.deepEqual([isWatching(now, null, null), isWatching(now, now, null), isWatching(now, null, now)], [false, false, false]);

  // 出来事の後に見たか。出来事の後に操作していれば、見た
  const created = now - 20 * MIN;
  assert.equal(sawAfter(created, created + MIN, created + MIN), true);
  assert.equal(sawAfter(created, null, created + 1), true);
  // 操作は出来事の前でも、その後も読み直しが続き、操作から10分以内なら、見た(画面を開いたまま読んでいた)
  assert.equal(sawAfter(created, created + 2 * MIN, created - MIN), true);
  assert.equal(sawAfter(created, created + 5 * MIN, created - 5 * MIN), true, "ちょうど10分は、見た");
  // 読み直しだけが続いていても、操作から10分を過ぎていれば、見ていない
  assert.equal(sawAfter(created, now, created - MIN), false);
  // 出来事の後に、読み直しも操作も無い
  assert.equal(sawAfter(created, created, created - MIN), false);
  assert.equal(sawAfter(created, created - 1, created - 1), false);
  assert.deepEqual([sawAfter(created, null, null), sawAfter(created, now, null)], [false, false]);
});

test("持つ物を次に確かめる時刻: 画面を見ていた物は3分後、まとめ待ちは前の通知の30分後", () => {
  const now = at(14).getTime();
  assert.equal(dueAtFor("hold-active", now, null), now + ACTIVE_RECHECK_MIN * MIN);
  assert.equal(dueAtFor("hold-active", now, now - 5 * MIN), now + ACTIVE_RECHECK_MIN * MIN);
  assert.equal(dueAtFor("hold-bundle", now, now - 5 * MIN), now + 25 * MIN);
  assert.equal(dueAtFor("hold-bundle", now, now - 40 * MIN), now, "30分より前に送っていれば、すぐ確かめる");
  assert.equal(dueAtFor("hold-bundle", now, null), now);
});

let seq = 0;
const item = (kind: PendingPush["kind"], hold: PendingPush["hold"], createdMs: number, dueMs: number, extra: Partial<PendingPush> = {}): PendingPush => ({
  id: ++seq,
  kind,
  hold,
  title: `${kind}の通知`,
  body: `#${seq} 題名${seq}\n1行目`,
  url: `/ai?task=t${seq}`,
  tag: `${kind}-${seq}`,
  dueMs,
  createdMs,
  ...extra,
});

test("持っている物の振り分け: 見た物は捨てる・質問は1通ずつ・報告と返信はまとめる", () => {
  const now = at(14).getTime();
  const never = () => false;
  const q = item("question", "active", now - 4 * MIN, now - MIN);
  const r1 = item("report", "bundle", now - 20 * MIN, now - MIN);
  const r2 = item("reply", "active", now - 4 * MIN, now - MIN);
  const later = item("report", "active", now - MIN, now + 2 * MIN);
  const laterQ = item("question", "active", now - MIN, now + 2 * MIN);
  const ids = (list: PendingPush[]) => list.map((i) => i.id);
  // 前のまとめから30分たっている
  const plan = planFlush([q, r1, r2, later, laterQ], { nowMs: now, lastBundleMs: now - 31 * MIN, seenAfter: never });
  assert.deepEqual([ids(plan.seen), ids(plan.singles), ids(plan.bundle), ids(plan.keep)], [[], [q.id], [r1.id, r2.id], [later.id, laterQ.id]]);
  // 前のまとめから30分たっていなければ、報告と返信は持つ。質問は送る
  const soon = planFlush([q, r1, r2], { nowMs: now, lastBundleMs: now - 29 * MIN, seenAfter: never });
  assert.deepEqual([ids(soon.singles), ids(soon.bundle), ids(soon.keep)], [[q.id], [], [r1.id, r2.id]]);
  // 出来事の後にアプリを開いていれば、捨てる(時刻が来ていなくても)
  const seen = planFlush([q, r1, later], { nowMs: now, lastBundleMs: null, seenAfter: (ms) => ms >= now - 4 * MIN });
  assert.deepEqual([ids(seen.seen), ids(seen.bundle)], [[q.id, later.id], [r1.id]]);
  // 夜の時刻でも、同じに振り分ける(時刻で分けない)
  const lateNow = at(2, 0, 16).getTime();
  const nq = item("question", "active", lateNow - 4 * MIN, lateNow - MIN);
  const nr = item("report", "bundle", lateNow - 20 * MIN, lateNow - MIN);
  const night = planFlush([nq, nr], { nowMs: lateNow, lastBundleMs: null, seenAfter: never });
  assert.deepEqual([ids(night.seen), ids(night.singles), ids(night.bundle), ids(night.keep)], [[], [nq.id], [nr.id], []]);
});

test("次に確かめる時刻: いちばん早い物。報告と返信はまとめの間隔も待つ。夜に掛かっても、朝まで延ばさない", () => {
  const now = at(14).getTime();
  const s = { nowMs: now, lastBundleMs: null as number | null };
  assert.equal(nextCheckMs([], s), null);
  const q = item("question", "active", now, now + 3 * MIN);
  const r = item("report", "bundle", now, now + 10 * MIN);
  assert.equal(nextCheckMs([r, q], s), now + 3 * MIN);
  // 報告は、前のまとめの30分後まで待つ。質問は、まとめの間隔を待たない
  assert.equal(nextCheckMs([r], { ...s, lastBundleMs: now - 5 * MIN }), now + 25 * MIN);
  assert.equal(nextCheckMs([r], { ...s, lastBundleMs: now - 50 * MIN }), now + 10 * MIN);
  assert.equal(nextCheckMs([q], { ...s, lastBundleMs: now - 5 * MIN }), now + 3 * MIN);
  // もう時刻の過ぎた物は、すぐ後(1秒後)に確かめる
  assert.equal(nextCheckMs([item("question", "active", now - 10 * MIN, now - 7 * MIN)], s), now + 1000);
  // 夜に時刻が来る物も、その時刻に確かめる(朝7時や9時へ延ばさない)
  const lateNow = at(23, 30).getTime();
  assert.equal(nextCheckMs([item("question", "active", lateNow, lateNow + 3 * MIN)], { nowMs: lateNow, lastBundleMs: null }), lateNow + 3 * MIN);
  const evening = at(22, 50).getTime();
  assert.equal(nextCheckMs([item("report", "bundle", evening, evening + 20 * MIN)], { nowMs: evening, lastBundleMs: null }), evening + 20 * MIN);
  const small = at(2).getTime();
  assert.equal(nextCheckMs([item("report", "bundle", small, small)], { nowMs: small, lastBundleMs: small - 10 * MIN }), small + 20 * MIN);
});

test("まとめの文面: 1件は元のまま。2件以上は、件数と1行目を並べ、端末の中で上書きする", () => {
  const now = at(14).getTime();
  const one = item("report", "bundle", now, now, { title: "📦 事業AI の報告", body: "#12 見積り\n出しました", url: "/ai?task=a", tag: "delivered-a" });
  assert.deepEqual(bundleText([one]), { title: "📦 事業AI の報告", body: "#12 見積り\n出しました", url: "/ai?task=a", tag: "delivered-a" });
  const two = item("reply", "bundle", now, now, { body: "#13 資料\n直しました", url: "/ai?task=b" });
  const three = item("report", "bundle", now, now, { body: "#14 連絡\n済みました", url: "/ai?task=c" });
  const four = item("report", "bundle", now, now, { body: "#15 日程\n組みました", url: "/ai?task=d" });
  assert.deepEqual(bundleText([one, two, three, four]), { title: "AIから 報告3件・返信1件", body: "#12 見積り\n#13 資料\n#14 連絡\nほか1件", url: "/ai", tag: BUNDLE_TAG });
  // 開く先が全部同じなら、そこを開く
  const same = bundleText([one, { ...two, url: "/ai?task=a" }]);
  assert.deepEqual([same.title, same.body, same.url], ["AIから 報告1件・返信1件", "#12 見積り\n#13 資料", "/ai?task=a"]);
  // 件数は、質問 → 報告 → 返信の順に言う。0件の種類は言わない
  assert.equal(countsLabel([{ kind: "reply" }, { kind: "question" }, { kind: "reply" }]), "質問1件・返信2件");
});

// ---- 持っておく仕組み(台帳つき) ----

const sent: PushPayload[] = [];
const useFake = (enabled = true) => {
  sent.length = 0;
  setPushTransport({ enabled: () => enabled, send: async (p) => (sent.push(p), 1) });
};
const clear = () => {
  const db = getDb();
  db.run(sql`DELETE FROM push_pending`);
  db.run(sql`DELETE FROM push_log`);
  db.run(sql`DELETE FROM page_views`);
  db.run(sql`DELETE FROM meta WHERE key = 'push.lastBundleAt'`);
  resetHumanSeen();
  useFake();
};
const text = (n: number, kind = "報告") => ({ title: `📦 事業AI の${kind}`, body: `#${n} 題名${n}\n1行目${n}`, url: `/ai?task=t${n}`, tag: `delivered-t${n}` });
const titles = () => sent.map((p) => p.title);
const pendingKinds = () => pendingPushes().map((p) => [p.kind, p.hold]);

test("昼: 最初の報告はすぐ送り、続く30分の報告と返信は、まとめて1通にする", async () => {
  clear();
  assert.equal(await notifyHuman("report", text(1), at(10, 0)), "send");
  assert.deepEqual(sent, [text(1)], "1通目は、元の通知のまま");
  assert.equal(await notifyHuman("report", text(2), at(10, 5)), "hold-bundle");
  assert.equal(await notifyHuman("reply", text(3, "返信"), at(10, 12)), "hold-bundle");
  assert.equal(sent.length, 1);
  assert.deepEqual(pendingKinds(), [["report", "bundle"], ["reply", "bundle"]]);
  // 30分の手前では、まだ送らない
  assert.equal(await flushDuePushes(at(10, 29)), 0);
  assert.equal(await flushDuePushes(at(10, 30)), 1);
  assert.deepEqual(sent[1], { title: "AIから 報告1件・返信1件", body: "#2 題名2\n#3 題名3", url: "/ai", tag: BUNDLE_TAG });
  assert.deepEqual(pendingPushes(), []);
  // まとめを送った後の30分も、同じ扱いになる
  assert.equal(await notifyHuman("report", text(4), at(10, 40)), "hold-bundle");
  // 次の出来事が来た時にも、時刻の来た物を先に片付ける(タイマーが動いていなくても送れる)
  assert.equal(await notifyHuman("report", text(5), at(11, 1)), "hold-bundle");
  assert.deepEqual(sent[2], text(4), "1件だけのまとめは、元の通知のまま");
  assert.deepEqual(pendingKinds(), [["report", "bundle"]]);
  // 30分より間が空けば、またすぐ送る
  assert.equal(await flushDuePushes(at(11, 31)), 1);
  assert.equal(await notifyHuman("report", text(6), at(12, 30)), "send");
  assert.equal(sent.length, 5);
});

test("昼: 質問は、まとめの間隔を待たずに、すぐ送る", async () => {
  clear();
  await notifyHuman("report", text(1), at(10, 0));
  const q = { title: "❓ 事業AI からの質問", body: "#7 題名7\nどちらにしますか", url: "/?q=1", tag: "question-1" };
  assert.equal(await notifyHuman("question", q, at(10, 1)), "send");
  assert.deepEqual(sent[1], q);
  // 質問を送っても、報告のまとめの間隔は変わらない
  assert.equal(await notifyHuman("report", text(2), at(10, 31)), "send");
});

test("夜も、昼と同じに送る: 質問はすぐ届き、報告と返信は30分ごとにまとまる(時刻で扱いを変えない)", async () => {
  clear();
  // 利用者が決めた(2026年11月12日):「夜の通知は止めなくて良い、夜間も作業進められるaiの特性が殺されてしまう」
  assert.equal(await notifyHuman("report", text(1), at(23, 5)), "send");
  const q = text(2, "質問");
  assert.equal(await notifyHuman("question", q, at(1, 0, 16)), "send");
  assert.deepEqual(sent, [text(1), q], "夜の報告も質問も、朝を待たずに届く");
  // 夜の報告と返信も、最初の1通はすぐ送り、続く30分の分は1通にまとめる
  assert.equal(await notifyHuman("report", text(3), at(3, 0, 16)), "send");
  assert.equal(await notifyHuman("report", text(4), at(3, 10, 16)), "hold-bundle");
  assert.equal(await notifyHuman("reply", text(5, "返信"), at(3, 20, 16)), "hold-bundle");
  assert.equal(await flushDuePushes(at(3, 29, 16)), 0);
  assert.equal(await flushDuePushes(at(3, 30, 16)), 1, "朝を待たずに、30分後にまとめを送る");
  assert.deepEqual(sent.at(-1), { title: "AIから 報告1件・返信1件", body: "#4 題名4\n#5 題名5", url: "/ai", tag: BUNDLE_TAG });
  assert.deepEqual(pendingPushes(), []);
  // 夜に画面を見ている最中の質問は、昼と同じに3分だけ持ち、見ていなければ送る
  markHumanSeen(at(4, 0, 16).getTime() - 30_000, true);
  assert.equal(await notifyHuman("question", text(6, "質問"), at(4, 0, 16)), "hold-active");
  assert.equal(await flushDuePushes(at(4, 2, 16)), 0);
  assert.equal(await flushDuePushes(at(4, 3, 16)), 1);
  assert.deepEqual(sent.at(-1), text(6, "質問"));
  // 朝のリマインドへ回す物は、残らない
  assert.deepEqual(pendingPushes(), []);
  // どの時刻でも、扱いは同じ(昼か夜かで分けない)
  for (let hour = 0; hour < 24; hour++) {
    clear();
    assert.equal(await notifyHuman("question", text(hour, "質問"), at(hour, 15, 20)), "send", `${hour}時の質問`);
    assert.equal(await notifyHuman("report", text(100 + hour), at(hour, 16, 20)), "send", `${hour}時の報告`);
    assert.equal(await notifyHuman("report", text(200 + hour), at(hour, 17, 20)), "hold-bundle", `${hour}時の続きの報告`);
    assert.equal(await flushDuePushes(at(hour, 45, 20)), 0, `${hour}時のまとめは、30分の手前では送らない`);
    assert.equal(await flushDuePushes(at(hour, 46, 20)), 1, `${hour}時のまとめ`);
    assert.equal(sent.length, 3);
  }
});

test("画面を見ている最中: すぐ送らず、3分後に確かめる。見ていれば捨て、見ていなければ送る", async () => {
  clear();
  // 30秒前に、画面で操作している
  markHumanSeen(at(10, 0).getTime() - 30_000, true);
  assert.equal(await notifyHuman("question", text(1, "質問"), at(10, 0)), "hold-active");
  assert.equal(await notifyHuman("report", text(2), at(10, 0)), "hold-active");
  assert.deepEqual(sent, []);
  // その後も画面を見ていた(操作はせず、読み直しだけが続いた)。確かめると、どちらも捨てる
  markHumanSeen(at(10, 1).getTime());
  assert.equal(await flushDuePushes(at(10, 2)), 0, "3分たつ前は、見た物を捨てるだけ");
  assert.deepEqual(pendingPushes(), []);
  assert.deepEqual(sent, []);
  // 出来事の直前に画面を閉じた(その後は読みに来ない)。3分後に送る
  markHumanSeen(at(11, 0).getTime() - 60_000, true);
  await notifyHuman("question", text(3, "質問"), at(11, 0));
  await notifyHuman("report", text(4), at(11, 0));
  assert.equal(await flushDuePushes(at(11, 2)), 0);
  assert.equal(await flushDuePushes(at(11, 3)), 2);
  assert.deepEqual(sent, [text(3, "質問"), text(4)]);
  // 持っている質問は、報告の「先に持っている物」に数えない(質問を待つ間も、初めの報告はすぐ送る)
  markHumanSeen(at(11, 4).getTime(), true);
  assert.equal(await notifyHuman("question", text(41, "質問"), at(11, 5)), "hold-active");
  resetHumanSeen();
  getDb().run(sql`DELETE FROM meta WHERE key = 'push.lastBundleAt'`);
  assert.equal(await notifyHuman("report", text(42), at(11, 6)), "send");
  assert.deepEqual(pendingKinds(), [["question", "active"]]);
  assert.equal(await flushDuePushes(at(11, 8)), 1);
  assert.deepEqual(sent.slice(2), [text(42), text(41, "質問")]);
  sent.length = 2;
  // 画面の行き来の記録でも、見たと分かる(サーバーを作り直して、覚えが消えた時)
  resetHumanSeen();
  assert.equal(await notifyHuman("report", text(5), at(11, 10)), "hold-bundle", "11:06 に送ったので、30分は持つ");
  assert.deepEqual(pendingKinds(), [["report", "bundle"]]);
  getDb().run(sql`INSERT INTO page_views (at, kind, path, device, app, sid) VALUES (${at(11, 20).toISOString()}, 'view', '/ai', 'phone', 1, 's1')`);
  assert.equal(await flushDuePushes(at(11, 40)), 0);
  assert.deepEqual(pendingPushes(), []);
  // 出来事より前の記録(11:20)では、見たことにしない。12:00 の報告はすぐ送り、12:05 の報告は30分後に送る
  assert.equal(await notifyHuman("report", text(6), at(12, 0)), "send");
  assert.equal(await notifyHuman("report", text(7), at(12, 5)), "hold-bundle");
  assert.equal(await flushDuePushes(at(12, 31)), 1);
  assert.deepEqual(sent.slice(2), [text(6), text(7)]);
});

test("次に確かめるタイマー: いちばん早い物の時刻に掛ける。まとめを待つ報告は、30分の間隔まで確かめ直さない", async () => {
  clear();
  assert.equal(await notifyHuman("report", text(1), at(10, 0)), "send");
  // 画面を見ている間の報告は、3分後に見たかを確かめる物として持つ。ただし、前の報告から30分は送れない
  markHumanSeen(at(10, 5).getTime() - 30_000, true);
  assert.equal(await notifyHuman("report", text(2), at(10, 5)), "hold-active");
  assert.equal(nextTimerMs(), at(10, 30).getTime(), "送れる時刻(前の報告の30分後)まで、確かめ直さない");
  // 質問は、まとめの間隔を待たない。3分後に確かめる
  assert.equal(await notifyHuman("question", text(3, "質問"), at(10, 6)), "hold-active");
  assert.equal(nextTimerMs(), at(10, 9).getTime());
  // 質問を送った後は、残った報告の時刻に掛け直す(過ぎた時刻のまま、1秒ごとに確かめ続けない)
  assert.equal(await flushDuePushes(at(10, 9)), 1);
  assert.deepEqual(sent.at(-1), text(3, "質問"));
  assert.equal(nextTimerMs(), at(10, 30).getTime());
  // 持っている物が無くなれば、タイマーを外す
  assert.equal(await flushDuePushes(at(10, 30)), 1);
  assert.deepEqual(pendingPushes(), []);
  assert.equal(nextTimerMs(), null);
});

test("PC で画面を開いたまま離れた時: 読み直しだけが続いても、通知は止めない", async () => {
  clear();
  // 9:00 に操作した後、画面を開いたまま。15秒ごとの読み直しだけが続く
  markHumanSeen(at(9, 0).getTime(), true);
  markHumanSeen(at(9, 20).getTime() - 10_000);
  // 9:20 の報告は、すぐ送る(最後の操作から10分を過ぎている)
  assert.equal(await notifyHuman("report", text(1), at(9, 20)), "send");
  // 続く報告は持つ。その後も読み直しだけが続くが、見たことにはしない。30分後にまとめて送る
  assert.equal(await notifyHuman("report", text(2), at(9, 25)), "hold-bundle");
  assert.equal(await notifyHuman("report", text(3), at(9, 30)), "hold-bundle");
  markHumanSeen(at(9, 49).getTime());
  assert.equal(await flushDuePushes(at(9, 50)), 1);
  assert.equal(sent[1].title, "AIから 報告2件");
  // 戻ってきて操作すると、その後の出来事は、また「見ている」扱いになる
  markHumanSeen(at(10, 30).getTime(), true);
  assert.equal(await notifyHuman("report", text(4), at(10, 30, )), "hold-active");
});

test("数の記録: 出来事・送った通知・まとめた数・見て捨てた数。中身は残さない", async () => {
  clear();
  const day = (h: number, m = 0) => at(h, m, 20);
  await notifyHuman("report", text(1), day(10, 0)); // すぐ送る
  await notifyHuman("report", text(2), day(10, 5)); // 持つ
  await notifyHuman("reply", text(3, "返信"), day(10, 6)); // 持つ
  await notifyHuman("question", text(4, "質問"), day(10, 7)); // すぐ送る
  await flushDuePushes(day(10, 30)); // まとめ1通
  // 夜の出来事も、昼と同じに数える。23:10 の報告はすぐ送り、23:20 の報告は持つ。その後に見たので、送らない
  await notifyHuman("report", text(5), day(23, 10));
  await notifyHuman("report", text(6), day(23, 20));
  markHumanSeen(day(23, 30).getTime(), true);
  assert.equal(await flushDuePushes(day(23, 40)), 0);
  assert.deepEqual(pushCounts(7, at(8, 0, 21)), { events: 6, pushes: 4, seen: 1, bundled: 2, undelivered: 0 });
  // 期間で絞る
  await notifyHuman("report", text(7), at(1, 0, 22));
  assert.deepEqual(pushCounts(7, at(8, 0, 22)), { events: 7, pushes: 5, seen: 1, bundled: 2, undelivered: 0 });
  assert.deepEqual(pushCounts(1, at(8, 0, 22)), { events: 1, pushes: 1, seen: 0, bundled: 0, undelivered: 0 });
  // 持っていた1件を、後から1通で送った時も、通知の数に入れる(まとめには数えない)
  await notifyHuman("report", text(8), at(10, 0, 22));
  await notifyHuman("report", text(9), at(10, 5, 22));
  await flushDuePushes(at(10, 35, 22));
  assert.deepEqual(pushCounts(1, at(11, 0, 22)), { events: 3, pushes: 3, seen: 0, bundled: 0, undelivered: 0 });
  // 古い記録は消す
  const columns = getDb().all<{ name: string }>(sql`SELECT name FROM pragma_table_info('push_log')`).map((c) => c.name);
  assert.deepEqual(columns, ["id", "at", "kind", "outcome"], "題名や本文は残さない");
  const logged = () => getDb().get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM push_log`)!.n;
  const kept = logged();
  assert.equal(kept > 0, true);
  // 残す日数の内の記録は、1件も消さない(今より前の記録を、すぐ消さない)
  prunePushLog(at(12, 0, 22));
  assert.equal(logged(), kept);
  prunePushLog(new Date(at(12, 0, 22).getTime() + 181 * 86_400_000));
  assert.equal(logged(), 0);
});

test("通知が使えない時は、何も持たない", async () => {
  clear();
  useFake(false);
  assert.equal(await notifyHuman("report", text(1), at(10, 0)), "off");
  assert.equal(await notifyHuman("question", text(2, "質問"), at(2, 0)), "off");
  assert.deepEqual([sent, pendingPushes()], [[], []]);
  assert.equal(await flushDuePushes(at(12, 0)), 0);
});

test("送り口: AIの質問・報告・返信は、どれもこの仕組みを通る", async () => {
  clear();
  getDb().run(sql`DELETE FROM questions`);
  getDb().run(sql`DELETE FROM tasks`);
  const AI = "ai:claude-code:haruki";
  const settle = () => new Promise((r) => setTimeout(r, 30));
  // 今の時刻で動く。すぐ送る物も、まとめを待つ物も、出来事は1件ずつ数える
  const handled = () => sent.length + pendingPushes().length;
  const a = createTask({ title: "見積りを返す", status: "todo", assigneeType: "ai" }, "human");
  askQuestion(a.id, "どちらにしますか", ["A", "B"], AI);
  await settle();
  assert.equal(handled(), 1);
  const first = sent[0] ?? pendingPushes()[0];
  assert.match(first.title, /からの質問/);
  assert.equal((first.tag ?? "").startsWith("question-"), true);
  const b = createTask({ title: "資料を直す", status: "todo", assigneeType: "ai" }, "human");
  completeTask(b.id, "直しました", AI);
  await settle();
  assert.equal(handled(), 2);
  const c = createTask({ title: "連絡する", status: "todo", assigneeType: "ai" }, "human");
  addComment(c.id, "先に電話しますか", "human");
  addComment(c.id, "電話にします", AI);
  await settle();
  assert.equal(handled(), 3);
  assert.deepEqual(pushCounts(1).events, 3);
  assert.deepEqual(getDb().all<{ kind: string }>(sql`SELECT kind FROM push_log ORDER BY id`).map((r) => r.kind), ["question", "report", "reply"], "種類を取り違えない");
  // 統計(get_stats と統計の画面)からも、同じ数が読める。中身は入らない。数えるのは直近7日(10日前の記録は入れない)
  getDb().run(sql`INSERT INTO push_log (at, kind, outcome) VALUES (${new Date(Date.now() - 10 * 86_400_000).toISOString()}, 'report', 'sent')`);
  assert.equal(computeStats().kpis.push7d.events, 3);
  assert.deepEqual(computeStats().kpis.push7d, pushCounts(7));
  assert.deepEqual(Object.keys(computeStats().kpis.push7d).sort(), ["bundled", "events", "pushes", "seen", "undelivered"]);
  // 人間のコメントの無いタスクへの AI のコメントは、知らせない(今までどおり)
  const d = createTask({ title: "メモ", status: "todo", assigneeType: "ai" }, "human");
  addComment(d.id, "途中の覚え書き", AI);
  await settle();
  assert.equal(handled(), 3);
  setPushTransport(null);
});

test("画面から読みに来た時刻: 人間のログインで読んだ時だけ覚える(AIの鍵では覚えない)。読むだけと操作を分ける", () => {
  process.env.APP_PASSWORD = "pw-646";
  process.env.API_TOKEN = "token-646";
  try {
    resetHumanSeen();
    const req = (headers: Record<string, string>) => new NextRequest("http://localhost/api/tasks", { headers: { origin: "http://localhost", ...headers } });
    // AIの鍵と、ログインの無い呼び出しでは、覚えない
    assert.equal(authenticateApi(req({ authorization: "Bearer token-646", "x-actor-id": "claude-code:haruki" })), "ai:claude-code:haruki");
    assert.equal(authenticateApi(req({})), null);
    assert.equal(authenticateApi(req({ cookie: `${SESSION_COOKIE}=1.0.bad` })), null);
    assert.deepEqual(humanSeenState(), { pollMs: null, actMs: null });
    // 人間のログインで読む(GET)と、読みに来た時刻だけを覚える。15秒ごとの読み直しが、これに当たる
    const before = Date.now();
    const cookie = `${SESSION_COOKIE}=${issueSession()}`;
    assert.equal(authenticateApi(req({ cookie })), "human");
    assert.equal((humanSeenState().pollMs ?? 0) >= before, true);
    assert.equal(humanSeenState().actMs, null);
    // 書き込み(GET でない呼び出し)は、画面で何かをした時刻としても覚える
    assert.equal(authenticateApi(new NextRequest("http://localhost/api/tasks", { method: "POST", headers: { origin: "http://localhost", cookie } })), "human");
    assert.equal((humanSeenState().actMs ?? 0) >= before, true);
  } finally {
    delete process.env.APP_PASSWORD;
    delete process.env.API_TOKEN;
    resetHumanSeen();
  }
});

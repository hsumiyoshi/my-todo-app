/**
 * 通知の出し方(#646)。夜は持つ・アプリで見た物は送らない・報告と返信は30分ごとにまとめる。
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
  isQuiet,
  isWatching,
  nextCheckMs,
  nightLine,
  planFlush,
  sawAfter,
  type PendingPush,
  type PolicyState,
} from "../lib/pushPolicy";
import { flushDuePushes, notifyHuman, pendingPushes, prunePushLog, pushCounts, setPushTransport, takeNightLine } from "../lib/pushQueue";
import { computeStats } from "../lib/stats";

const MIN = 60_000;
/** その日の、その時刻(サーバーの時刻) */
const at = (h: number, m = 0, day = 15) => new Date(2031, 2, day, h, m, 0);

// ---- 決まり(台帳を読まない) ----

test("夜の時間: 23時から、7時の手前まで", () => {
  assert.deepEqual([22, 23, 0, 3, 6, 7, 12].map(isQuiet), [false, true, true, true, true, false, false]);
});

test("出来事が起きた時: 夜は持つ → 画面を見ている最中は持つ → 質問はすぐ → 報告と返信は30分に1通", () => {
  const now = at(14).getTime();
  const base: PolicyState = { hour: 14, nowMs: now, watching: false, lastBundleMs: null, pendingBundle: false };
  // 昼。質問も、初めの報告・返信も、すぐ送る
  assert.deepEqual((["question", "report", "reply"] as const).map((k) => decide(k, base)), ["send", "send", "send"]);
  // 夜は、どれも持つ(画面を見ていても、夜の扱いが先)
  for (const hour of [23, 0, 6]) assert.deepEqual((["question", "report", "reply"] as const).map((k) => decide(k, { ...base, hour, watching: true })), ["hold-night", "hold-night", "hold-night"]);
  assert.equal(decide("report", { ...base, hour: 7 }), "send");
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
  assert.equal(dueAtFor("hold-night", now, now - 5 * MIN), now);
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

test("持っている物の振り分け: 見た物は捨てる・夜は送らない・質問は1通ずつ・報告と返信はまとめる", () => {
  const now = at(14).getTime();
  const never = () => false;
  const q = item("question", "active", now - 4 * MIN, now - MIN);
  const r1 = item("report", "bundle", now - 20 * MIN, now - MIN);
  const r2 = item("reply", "active", now - 4 * MIN, now - MIN);
  const later = item("report", "active", now - MIN, now + 2 * MIN);
  const laterQ = item("question", "active", now - MIN, now + 2 * MIN);
  const ids = (list: PendingPush[]) => list.map((i) => i.id);
  // 昼。前のまとめから30分たっている
  const plan = planFlush([q, r1, r2, later, laterQ], { hour: 14, nowMs: now, lastBundleMs: now - 31 * MIN, seenAfter: never });
  assert.deepEqual([ids(plan.seen), ids(plan.singles), ids(plan.bundle), ids(plan.keep)], [[], [q.id], [r1.id, r2.id], [later.id, laterQ.id]]);
  // 前のまとめから30分たっていなければ、報告と返信は持つ。質問は送る
  const soon = planFlush([q, r1, r2], { hour: 14, nowMs: now, lastBundleMs: now - 29 * MIN, seenAfter: never });
  assert.deepEqual([ids(soon.singles), ids(soon.bundle), ids(soon.keep)], [[q.id], [], [r1.id, r2.id]]);
  // 出来事の後にアプリを開いていれば、捨てる(時刻が来ていなくても)
  const seen = planFlush([q, r1, later], { hour: 14, nowMs: now, lastBundleMs: null, seenAfter: (ms) => ms >= now - 4 * MIN });
  assert.deepEqual([ids(seen.seen), ids(seen.bundle)], [[q.id, later.id], [r1.id]]);
  // 夜は、時刻が来ていても送らない。見た物は、夜でも捨てる
  const night = planFlush([q, r1], { hour: 23, nowMs: now, lastBundleMs: null, seenAfter: (ms) => ms === r1.createdMs });
  assert.deepEqual([ids(night.seen), ids(night.singles), ids(night.bundle), ids(night.keep)], [[r1.id], [], [], [q.id]]);
  // 夜の分は、朝のリマインドが拾うまで持つ(9時の手前まで)。9時を過ぎても残っていれば、昼の物として送る
  const nq = item("question", "night", now - 9 * 60 * MIN, now - 9 * 60 * MIN);
  const nr = item("report", "night", now - 9 * 60 * MIN, now - 9 * 60 * MIN);
  const early = planFlush([nq, nr], { hour: 8, nowMs: now, lastBundleMs: null, seenAfter: never });
  assert.deepEqual([ids(early.singles), ids(early.bundle), ids(early.keep)], [[], [], [nq.id, nr.id]]);
  const fallback = planFlush([nq, nr], { hour: 9, nowMs: now, lastBundleMs: null, seenAfter: never });
  assert.deepEqual([ids(fallback.singles), ids(fallback.bundle), ids(fallback.keep)], [[nq.id], [nr.id], []]);
});

test("次に確かめる時刻: いちばん早い物。報告と返信はまとめの間隔も待つ。夜の分は朝に確かめる", () => {
  const day0 = at(0).getTime();
  const now = at(14).getTime();
  const s = { hour: 14, nowMs: now, lastBundleMs: null as number | null, startOfDayMs: day0 };
  assert.equal(nextCheckMs([], s), null);
  const q = item("question", "active", now, now + 3 * MIN);
  const r = item("report", "bundle", now, now + 10 * MIN);
  assert.equal(nextCheckMs([r, q], s), now + 3 * MIN);
  // 報告は、前のまとめの30分後まで待つ
  assert.equal(nextCheckMs([r], { ...s, lastBundleMs: now - 5 * MIN }), now + 25 * MIN);
  assert.equal(nextCheckMs([r], { ...s, lastBundleMs: now - 50 * MIN }), now + 10 * MIN);
  // もう時刻の過ぎた物は、すぐ後(1秒後)に確かめる
  assert.equal(nextCheckMs([item("question", "active", now - 10 * MIN, now - 7 * MIN)], s), now + 1000);
  // 夜の分は、次の朝9時。夜の間に持った昼の物は、次の朝7時
  const n = item("report", "night", now, now);
  assert.equal(nextCheckMs([n], s), at(9, 0, 16).getTime());
  assert.equal(nextCheckMs([n], { ...s, hour: 2, nowMs: at(2).getTime() }), at(9).getTime());
  const lateNow = at(23, 30).getTime();
  assert.equal(nextCheckMs([item("question", "active", lateNow - 40 * MIN, lateNow - 37 * MIN)], { hour: 23, nowMs: lateNow, lastBundleMs: null, startOfDayMs: day0 }), at(7, 0, 16).getTime());
  // 昼に持った物の時刻が夜に掛かる時も、朝7時まで待つ
  const evening = at(22, 50).getTime();
  assert.equal(nextCheckMs([item("report", "bundle", evening, evening + 20 * MIN)], { hour: 22, nowMs: evening, lastBundleMs: null, startOfDayMs: day0 }), at(7, 0, 16).getTime());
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
  assert.equal(nightLine([{ kind: "report" }, { kind: "question" }]), "🌙 夜の間のAI: 質問1件・報告1件");
  assert.equal(nightLine([]), null);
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

test("夜: 何も送らず、朝のリマインドに件数だけを足す。見た物は数えない", async () => {
  clear();
  assert.equal(await notifyHuman("report", text(1), at(23, 5)), "hold-night");
  assert.equal(await notifyHuman("question", text(2, "質問"), at(1, 0, 16)), "hold-night");
  assert.equal(await notifyHuman("report", text(3), at(6, 59, 16)), "hold-night");
  assert.equal(await flushDuePushes(at(3, 0, 16)), 0);
  assert.equal(await flushDuePushes(at(7, 30, 16)), 0, "朝のリマインドが拾うまで、送らない");
  assert.deepEqual(sent, []);
  assert.equal(takeNightLine(at(7, 37, 16)), "🌙 夜の間のAI: 質問1件・報告2件");
  assert.deepEqual(pendingPushes(), []);
  assert.equal(takeNightLine(at(7, 38, 16)), null, "拾った物は、もう数えない");
  // アプリで見た物は、朝の件数に入れない
  await notifyHuman("report", text(4), at(23, 30, 16));
  await notifyHuman("question", text(5, "質問"), at(0, 30, 17));
  markHumanSeen(at(0, 10, 17).getTime(), true);
  assert.equal(takeNightLine(at(7, 37, 17)), "🌙 夜の間のAI: 質問1件");
  // 夜の分が全部見えていれば、行を足さない
  await notifyHuman("report", text(6), at(2, 0, 18));
  markHumanSeen(at(2, 30, 18).getTime(), true);
  assert.equal(takeNightLine(at(7, 37, 18)), null);
  assert.deepEqual(pendingPushes(), []);
  // 夜の分を持っていても、朝7時を過ぎた報告は、すぐ送る(夜の分は、まとめ待ちに数えない)
  await notifyHuman("report", text(61), at(3, 0, 18));
  assert.equal(await notifyHuman("report", text(62), at(7, 10, 18)), "send");
  assert.deepEqual(sent.at(-1), text(62));
  assert.deepEqual(pendingKinds(), [["report", "night"]]);
  assert.equal(takeNightLine(at(7, 37, 18)), "🌙 夜の間のAI: 報告1件");
  // 昼に持った物(まとめ待ち)は、朝の行に入れない
  await notifyHuman("report", text(7), at(22, 0, 18));
  await notifyHuman("report", text(8), at(22, 10, 18));
  assert.equal(takeNightLine(at(7, 37, 19)), null);
  assert.deepEqual(pendingKinds(), [["report", "bundle"]]);
});

test("夜の分は、朝のリマインドが出なかった日は、9時から昼の物として送る", async () => {
  clear();
  await notifyHuman("question", text(1, "質問"), at(2, 0));
  await notifyHuman("report", text(2), at(2, 5));
  await notifyHuman("report", text(3), at(2, 6));
  assert.equal(await flushDuePushes(at(8, 59)), 0);
  assert.equal(await flushDuePushes(at(9, 0)), 2);
  assert.deepEqual(titles(), ["📦 事業AI の質問", "AIから 報告2件"]);
  assert.deepEqual(pendingPushes(), []);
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

test("数の記録: 出来事・送った通知・朝に回した数・見て捨てた数。中身は残さない", async () => {
  clear();
  const day = (h: number, m = 0) => at(h, m, 20);
  await notifyHuman("report", text(1), day(10, 0)); // すぐ送る
  await notifyHuman("report", text(2), day(10, 5)); // 持つ
  await notifyHuman("reply", text(3, "返信"), day(10, 6)); // 持つ
  await notifyHuman("question", text(4, "質問"), day(10, 7)); // すぐ送る
  await flushDuePushes(day(10, 30)); // まとめ1通
  await notifyHuman("report", text(5), day(23, 10)); // 夜
  await notifyHuman("report", text(6), day(23, 20)); // 夜。この後に見る
  markHumanSeen(day(23, 30).getTime(), true);
  takeNightLine(at(7, 37, 21));
  assert.deepEqual(pushCounts(7, at(8, 0, 21)), { events: 6, pushes: 3, digest: 0, seen: 2, bundled: 2 });
  // 夜の分を見なかった時は、朝に回した数に入る
  await notifyHuman("report", text(7), at(1, 0, 22));
  takeNightLine(at(7, 37, 22));
  assert.deepEqual(pushCounts(7, at(8, 0, 22)), { events: 7, pushes: 3, digest: 1, seen: 2, bundled: 2 });
  // 期間で絞る
  assert.deepEqual(pushCounts(1, at(8, 0, 22)), { events: 1, pushes: 0, digest: 1, seen: 0, bundled: 0 });
  // 持っていた1件を、後から1通で送った時も、通知の数に入れる(まとめには数えない)
  await notifyHuman("report", text(8), at(10, 0, 22));
  await notifyHuman("report", text(9), at(10, 5, 22));
  await flushDuePushes(at(10, 35, 22));
  assert.deepEqual(pushCounts(1, at(11, 0, 22)), { events: 3, pushes: 2, digest: 1, seen: 0, bundled: 0 });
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
  assert.equal(takeNightLine(at(7, 37)), null);
});

test("送り口: AIの質問・報告・返信は、どれもこの仕組みを通る", async () => {
  clear();
  getDb().run(sql`DELETE FROM questions`);
  getDb().run(sql`DELETE FROM tasks`);
  const AI = "ai:claude-code:haruki";
  const settle = () => new Promise((r) => setTimeout(r, 30));
  // 今の時刻で動くので、夜なら持ち、昼なら送る。どちらでも、出来事は1件ずつ数える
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
  assert.deepEqual(Object.keys(computeStats().kpis.push7d).sort(), ["bundled", "digest", "events", "pushes", "seen"]);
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

/**
 * 夜の0時〜朝7時に AI が書いた報告・質問・返信を、朝7時まで預かる(#1748)。
 * 時刻の決まり(lib/nightRule.ts)・通知(lib/pushPolicy.ts と lib/pushQueue.ts)・画面に出す物(lib/night.ts)を確かめる
 */
import "./setup";
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { addComment, completeTask, createTask } from "../lib/tasks";
import { askQuestion } from "../lib/questions";
import { aiFeed } from "../lib/aiFeed";
import { yourTurnCounts } from "../lib/waitOn";
import { issueSession, SESSION_COOKIE } from "../lib/auth";
import { markHumanSeen, resetHumanSeen } from "../lib/humanSeen";
import { closeTonight, deliveredAt, nightHeldTasks, nightHold, nightOn, nightState, openTonight, setNightOn } from "../lib/night";
import { nextNightEnd, nightOf, saysKeepGoing } from "../lib/nightRule";
import { bundleText, decide, dueAtFor, nextCheckMs, planFlush, type PendingPush } from "../lib/pushPolicy";
import { flushDuePushes, keepGoingTonight, nextTimerMs, notifyHuman, pendingPushes, pushCounts, setPushTransport, switchNight } from "../lib/pushQueue";
import type { PushPayload } from "../lib/push";
import { GET as nightGet, POST as nightPost } from "../app/api/night/route";

const MIN = 60_000;
const AI = "ai:claude-code:haruki";
/** その日の、その時刻(サーバーの時刻) */
const at = (h: number, m = 0, day = 15) => new Date(2031, 2, day, h, m, 0);
const iso = (h: number, m = 0, day = 15) => at(h, m, day).toISOString();

const sent: PushPayload[] = [];
beforeEach(() => {
  const db = getDb();
  for (const t of ["push_pending", "push_log", "page_views", "questions", "activity_log", "tasks"]) db.run(sql`DELETE FROM ${sql.raw(t)}`);
  db.run(sql`DELETE FROM meta WHERE key LIKE 'night.%' OR key = 'push.lastBundleAt'`);
  resetHumanSeen();
  sent.length = 0;
  setPushTransport({ enabled: () => true, send: async (p) => (sent.push(p), 1) });
});
const text = (n: number, kind = "報告") => ({ title: `📦 事業AI の${kind}`, body: `#${n} 題名${n}\n1行目${n}`, url: `/ai?task=t${n}`, tag: `delivered-t${n}` });

// ---- 時刻の決まり ----

test("夜は0時ちょうどから、朝7時の手前まで。7時は昼", () => {
  const night = { fromMs: at(0).getTime(), untilMs: at(7).getTime() };
  assert.deepEqual(nightOf(at(0).getTime()), night);
  assert.deepEqual(nightOf(at(3, 20).getTime()), night);
  assert.deepEqual(nightOf(at(7).getTime() - 1), night);
  assert.equal(nightOf(at(7).getTime()), null);
  assert.equal(nightOf(at(0).getTime() - 1), null, "23時台は昼と同じ");
  assert.equal(nightOf(at(14).getTime()), null);
  // 次の7時: 夜の間はその朝、7時からは次の日の朝
  assert.equal(nextNightEnd(at(3).getTime()), at(7).getTime());
  assert.equal(nextNightEnd(at(7).getTime()), at(7, 0, 16).getTime());
  assert.equal(nextNightEnd(at(22).getTime()), at(7, 0, 16).getTime());
});

test("「今夜は続ける」は、その行がそれだけの時に効く。文の途中で触れただけでは効かない", () => {
  for (const ok of ["今夜は続ける", "今夜は続けます。", "今夜はまだ続けるよ", "1ア\n今夜は続ける", "💬 回答: 今夜は続ける", "🔙 差し戻し: 今夜は続けたい"]) assert.equal(saysKeepGoing(ok), true, ok);
  for (const no of ["今夜は続けると書けばいい?", "今夜は続けない", "「今夜は続ける」のボタンを大きくして", "今夜は寝る", "続ける", ""]) assert.equal(saysKeepGoing(no), false, no);
});

// ---- 通知の決まり(データベースを読まない) ----

test("通知の決まり: 預かっている夜は、画面を見ていても、質問でも、朝7時まで持つ", () => {
  const now = at(2).getTime();
  const until = at(7).getTime();
  const base = { nowMs: now, watching: false, lastBundleMs: null, pendingBundle: false, nightUntilMs: until };
  assert.deepEqual((["question", "report", "reply"] as const).map((k) => decide(k, base)), ["hold-night", "hold-night", "hold-night"]);
  assert.equal(decide("question", { ...base, watching: true }), "hold-night");
  assert.equal(decide("question", { ...base, nightUntilMs: null }), "send");
  assert.equal(dueAtFor("hold-night", now, now - MIN, until), until);
});

let seq = 0;
const item = (kind: PendingPush["kind"], hold: PendingPush["hold"], createdMs: number, dueMs: number): PendingPush => ({
  id: ++seq,
  kind,
  hold,
  title: `${kind}の通知`,
  body: `#${seq} 題名${seq}\n1行目`,
  url: `/ai?task=t${seq}`,
  tag: `${kind}-${seq}`,
  dueMs,
  createdMs,
});

test("振り分け: 夜の間はどれも持ち、朝は質問も含めて1通にまとめる。夜に画面を触っていても、見た事にしない", () => {
  const until = at(7).getTime();
  const q = item("question", "night", at(1).getTime(), until);
  const r = item("report", "night", at(2).getTime(), until);
  // 23:59 に、画面を見ていて持った物。0時を過ぎたら、朝まで持つ
  const before = item("question", "active", at(0).getTime() - MIN, at(0).getTime() + 2 * MIN);
  const ids = (list: PendingPush[]) => list.map((i) => i.id);
  const seenAt = (sawMs: number) => (createdMs: number) => sawMs > createdMs;
  const night = planFlush([q, r, before], { nowMs: at(3).getTime(), lastBundleMs: null, seenAfter: () => false, nightUntilMs: until });
  assert.deepEqual([ids(night.keep), ids(night.singles), ids(night.bundle), ids(night.seen)], [[q.id, r.id, before.id], [], [], []]);
  // 4時に画面を触った。預かった物は画面に出ていないので残る。0時より前の物は、画面に出ていたので見た
  const touched = planFlush([q, r, before], { nowMs: at(4, 1).getTime(), lastBundleMs: null, seenAfter: seenAt(at(4).getTime()), nightUntilMs: until });
  assert.deepEqual([ids(touched.keep), ids(touched.seen)], [[q.id, r.id], [before.id]]);
  // 朝7時。夜の質問は、1通ずつでなく、まとめに入れる
  const morning = planFlush([q, r], { nowMs: until, lastBundleMs: null, seenAfter: seenAt(at(4).getTime()) });
  assert.deepEqual([ids(morning.bundle), ids(morning.singles), ids(morning.keep)], [[q.id, r.id], [], []]);
  // 7時より後にアプリを開いていれば、もう画面で見えたので送らない
  const opened = planFlush([q, r], { nowMs: at(7, 30).getTime(), lastBundleMs: null, seenAfter: seenAt(at(7, 5).getTime()) });
  assert.deepEqual(ids(opened.seen), [q.id, r.id]);
  // 次に確かめるのは朝7時。0時より前に持った物があっても、夜の間に何度も確かめない
  assert.equal(nextCheckMs([q, r, before], { nowMs: at(3).getTime(), lastBundleMs: null, nightUntilMs: until }), until);
  // 夜の質問も、まとめの間隔を待つ
  assert.equal(nextCheckMs([q], { nowMs: until, lastBundleMs: until - 10 * MIN }), until + 20 * MIN);
});

test("朝の1通の文: 「夜の間に」と付け、答えを待つ質問を先に並べる", () => {
  const until = at(7).getTime();
  const r = item("report", "night", at(1).getTime(), until);
  const q = item("question", "night", at(2).getTime(), until);
  const out = bundleText([r, q]);
  assert.equal(out.title, "夜の間に、AIから 質問1件・報告1件");
  assert.equal(out.body, `#${q.id} 題名${q.id}\n#${r.id} 題名${r.id}`);
  assert.equal(out.url, "/ai");
  // 昼の物が混じる時は、「夜の間に」と言わない
  assert.equal(bundleText([r, item("reply", "bundle", until, until)]).title, "AIから 報告1件・返信1件");
  // 1件だけなら、元の通知のまま
  assert.equal(bundleText([q]).title, "questionの通知");
});

// ---- 通知を持っておく仕組み ----

test("夜に来た質問・報告・返信は送らず、朝7時に1通で届く", async () => {
  assert.equal(await notifyHuman("report", text(1), at(23, 50, 14)), "send", "0時の前は、すぐ送る");
  assert.equal(await notifyHuman("question", text(2, "質問"), at(0, 0)), "hold-night");
  assert.equal(await notifyHuman("report", text(3), at(3, 0)), "hold-night");
  markHumanSeen(at(5, 0).getTime(), true);
  assert.equal(await notifyHuman("reply", text(4, "返信"), at(5, 1)), "hold-night", "画面を触っていても、朝まで持つ");
  assert.equal(nextTimerMs(), at(7).getTime());
  assert.equal(await flushDuePushes(at(6, 59)), 0);
  assert.equal(sent.length, 1);
  assert.equal(await flushDuePushes(at(7)), 1);
  assert.deepEqual([sent[1].title, sent[1].body], ["夜の間に、AIから 質問1件・報告1件・返信1件", "#2 題名2\n#3 題名3\n#4 題名4"]);
  assert.deepEqual(pendingPushes(), []);
  assert.deepEqual(pushCounts(7, at(8)), { events: 4, pushes: 2, seen: 0, bundled: 3, undelivered: 0 });
  // 朝の後は、昼の決まりに戻る
  assert.equal(await notifyHuman("question", text(5, "質問"), at(7, 1)), "send");
});

test("「今夜は続ける」: 預かっていた通知を捨て、その朝までは昼と同じに送る。次の夜は、また預かる", async () => {
  await notifyHuman("report", text(1), at(1, 0));
  assert.equal(keepGoingTonight(at(1, 30)), iso(7));
  assert.deepEqual([pendingPushes(), sent], [[], []], "画面にすぐ全部出るので、通知は送らない");
  assert.equal(await notifyHuman("question", text(2, "質問"), at(2, 0)), "send");
  assert.equal(await notifyHuman("question", text(3, "質問"), at(2, 0, 16)), "hold-night", "次の夜には残らない");
  // 昼のうちに書いた時は、次の夜に効く
  assert.equal(keepGoingTonight(at(21, 0, 16)), iso(7, 0, 17));
  assert.equal(nightHold(at(2, 0, 17).getTime()), null);
  // やめると、朝まで預かる
  closeTonight();
  assert.deepEqual(nightHold(at(2, 0, 17).getTime()), { fromMs: at(0, 0, 17).getTime(), untilMs: at(7, 0, 17).getTime() });
});

test("決まりを外すと、夜も昼と同じに送る。戻すと、また預かる", async () => {
  await notifyHuman("report", text(1), at(1, 0));
  switchNight(false, at(1, 10));
  assert.equal(nightOn(), false);
  assert.deepEqual(pendingPushes(), []);
  assert.equal(await notifyHuman("question", text(2, "質問"), at(2, 0)), "send");
  assert.equal(nightState(at(2, 0).getTime()).holding, false);
  switchNight(true, at(2, 10));
  assert.equal(await notifyHuman("question", text(3, "質問"), at(2, 20)), "hold-night");
  switchNight(true, at(2, 30));
  assert.equal(pendingPushes().length, 1, "使うにした時は、預かっている物を捨てない");
});

test("人間がコメントに「今夜は続ける」と書くと効く。AI が書いても、注記でも効かない", () => {
  const t = createTask({ title: "見積りを返す", status: "todo", assigneeType: "ai" }, "human");
  const until = () => getDb().get<{ value: string } | undefined>(sql`SELECT value FROM meta WHERE key = 'night.openUntil'`)?.value ?? null;
  addComment(t.id, "今夜は続ける", AI);
  assert.equal(until(), null);
  addComment(t.id, "直してください\n今夜は続ける", "human");
  assert.equal(until(), new Date(nextNightEnd(Date.now())).toISOString());
});

// ---- 画面に出す物 ----

/** 履歴の時刻を、決めた時刻に直す(コメントと質問は、今の時刻で記録されるため) */
const stamp = (taskId: string, when: string) => {
  const db = getDb();
  db.run(sql`UPDATE activity_log SET created_at = ${when} WHERE id = (SELECT MAX(id) FROM activity_log WHERE task_id = ${taskId} AND action = 'comment')`);
};
const make = (title: string) => {
  const t = createTask({ title, status: "todo", assigneeType: "ai", assigneeId: "claude-code:haruki" }, "human");
  getDb().run(sql`UPDATE tasks SET created_at = ${iso(12, 0, 14)}, updated_at = ${iso(12, 0, 14)} WHERE id = ${t.id}`);
  getDb().run(sql`UPDATE activity_log SET created_at = ${iso(12, 0, 14)} WHERE task_id = ${t.id}`);
  return t.id;
};
const say = (id: string, who: string, when: string, body = "書きました") => {
  addComment(id, body, who);
  stamp(id, when);
};

test("預かるタスク: 夜に AI が書き、その後に人間が書いていない物だけ", () => {
  const day = make("昼に返事が来た");
  say(day, AI, iso(23, 0, 14));
  const night = make("夜に返事が来た");
  say(night, AI, iso(2, 0));
  const answered = make("夜に人間が開いて返した");
  say(answered, AI, iso(1, 0));
  say(answered, "human", iso(1, 30), "見ました");
  const again = make("人間が返した後に、また AI が書いた");
  say(again, "human", iso(1, 0), "どうですか");
  say(again, AI, iso(1, 40));
  const asked = make("夜に質問が来た");
  askQuestion(asked, "どちらにしますか", ["A", "B"], AI);
  getDb().run(sql`UPDATE questions SET created_at = ${iso(3)} WHERE task_id = ${asked}`);
  getDb().run(sql`UPDATE activity_log SET created_at = ${iso(3)} WHERE task_id = ${asked} AND action != 'create'`);
  const now = at(4).getTime();
  assert.deepEqual([...nightHeldTasks(now)].sort(), [night, again, asked].sort());
  assert.deepEqual(nightState(now), { on: true, holding: true, open: false, until: iso(7), count: 3 });
  // 朝7時からは、何も預からない
  assert.deepEqual([...nightHeldTasks(at(7).getTime())], []);
  assert.deepEqual(nightState(at(7).getTime()), { on: true, holding: false, open: false, until: null, count: 0 });
  // 「今夜は続ける」の夜は、全部出る
  openTonight(now);
  assert.deepEqual([...nightHeldTasks(now)], []);
  assert.deepEqual(nightState(now), { on: true, holding: false, open: true, until: iso(7), count: 0 });
});

test("画面: 夜に預かった物は、人間の一覧と「あなたの番」の数から外れ、AI には全部返る。朝には出て、新着になる", () => {
  const dayId = make("昼の報告");
  completeTask(dayId, "出来ました", AI);
  stamp(dayId, iso(20, 0, 14));
  getDb().run(sql`UPDATE tasks SET reported_at = ${iso(20, 0, 14)}, updated_at = ${iso(20, 0, 14)} WHERE id = ${dayId}`);
  const nightId = make("夜の報告");
  completeTask(nightId, "夜に出来ました", AI);
  stamp(nightId, iso(2));
  getDb().run(sql`UPDATE tasks SET reported_at = ${iso(2)}, updated_at = ${iso(2)} WHERE id = ${nightId}`);
  const askId = make("夜の質問");
  askQuestion(askId, "どちらにしますか", ["A", "B"], AI);
  getDb().run(sql`UPDATE questions SET created_at = ${iso(3)} WHERE task_id = ${askId}`);
  getDb().run(sql`UPDATE activity_log SET created_at = ${iso(3)} WHERE task_id = ${askId} AND action != 'create'`);
  const threads = (now: Date, night: boolean) => aiFeed(now.getTime(), { night }).flatMap((c) => c.threads);
  const shown = (now: Date, night: boolean) => threads(now, night).map((t) => t.task.id).sort();
  const all = [dayId, nightId, askId].sort();
  assert.deepEqual(shown(at(4), true), [dayId]);
  assert.deepEqual(shown(at(4), false), all, "AI の鍵で読む時は、隠さない");
  assert.deepEqual(shown(at(7), true), all);
  // 数も同じ。報告と質問の両方を外す
  const turn = (now: Date, night: boolean) => {
    const c = yourTurnCounts(now.getTime(), { night });
    return [c.review, c.questions];
  };
  assert.deepEqual([turn(at(4), true), turn(at(4), false), turn(at(7), true)], [[1, 0], [2, 1], [2, 1]]);
  // 新着の印に使う時刻: 夜の物は朝7時、昼の物は書いた時刻
  const by = new Map(threads(at(8), true).map((t) => [t.task.id, t.newAt]));
  assert.deepEqual([by.get(dayId), by.get(nightId)], [iso(20, 0, 14), iso(7)]);
});

test("届いた時刻: 夜の途中で「今夜は続ける」にした時は、その時刻。決まりを外していれば、書いた時刻", () => {
  assert.equal(deliveredAt(iso(12)), iso(12));
  assert.equal(deliveredAt(iso(2)), iso(7));
  openTonight(at(3).getTime());
  assert.equal(deliveredAt(iso(2)), iso(3), "預かっていた物は、続けると決めた時に出る");
  assert.equal(deliveredAt(iso(4)), iso(4), "決めた後の物は、すぐ出る");
  setNightOn(false);
  assert.equal(deliveredAt(iso(2)), iso(2));
});

test("/api/night: 人間だけが見て、変えられる", async () => {
  process.env.APP_PASSWORD = "pw-1748";
  process.env.API_TOKEN = "token-1748";
  try {
    const call = (method: string, headers: Record<string, string>, body?: unknown) =>
      new NextRequest("http://localhost/api/night", { method, headers: { origin: "http://localhost", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const human = { cookie: `${SESSION_COOKIE}=${issueSession()}` };
    const ai = { authorization: "Bearer token-1748", "x-actor-id": "claude-code:haruki" };
    assert.deepEqual([(await nightGet(call("GET", {}))).status, (await nightGet(call("GET", ai))).status, (await nightGet(call("GET", human))).status], [401, 403, 200]);
    assert.deepEqual([(await nightPost(call("POST", {}, { action: "off" }))).status, (await nightPost(call("POST", ai, { action: "off" }))).status], [401, 403]);
    assert.equal(nightOn(), true);
    const off = await nightPost(call("POST", human, { action: "off" }));
    assert.deepEqual([off.status, (await off.json()).night.on, nightOn()], [200, false, false]);
    assert.equal((await (await nightPost(call("POST", human, { action: "on" }))).json()).night.on, true);
    await nightPost(call("POST", human, { action: "open" }));
    assert.equal(nightHold(nextNightEnd(Date.now()) - MIN), null, "次の朝の手前まで、預からない");
    await nightPost(call("POST", human, { action: "hold" }));
    assert.notEqual(nightHold(nextNightEnd(Date.now()) - MIN), null);
    assert.equal((await nightPost(call("POST", human, { action: "x" }))).status, 400);
    assert.equal((await nightPost(call("POST", human))).status, 400);
  } finally {
    delete process.env.APP_PASSWORD;
    delete process.env.API_TOKEN;
    resetHumanSeen();
  }
});

/**
 * 今夜の順番(#1759)。秘書が夕方に順番と訳を付け、20時から 23:45 まで、残り時間に入る分だけをホームの頭に出す。
 * Claude API は偽のモデル(setCloneModelForTest)で受ける。本物には送らない。題名は作り物
 */
import "./setup";
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { addComment, claimTask, completeTask, createTask, getTask, updateTask, ValidationError, type Task } from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { setPrerequisites } from "../lib/deps";
import { setAside } from "../lib/aside";
import { setToday } from "../lib/todayMark";
import { sessionView } from "../lib/aiView";
import type { ModelCall, ModelReply } from "../lib/chat/turn";
import { listRuns } from "../lib/clone/store";
import { eveningDue, hourlyInFlight, kickHourly, runHourlyEvening, setCloneModelForTest, startEvening } from "../lib/clone/run";
import { CLONE_EVENING_SYSTEM } from "../lib/clone/prompt";
import { EVENING_TOOLS, PROPOSE_EVENING } from "../lib/clone/tools";
import { answerConsult, askConsults, askPrep, consultsForAi, consultsOf, lastPrep } from "../lib/chief/consult";
import { stalledTasks } from "../lib/chief/stall";
import { eveningCandidates, eveningPool } from "../lib/evening/pool";
import { acceptEvening, eveningContext, eveningLines, EVENING_FIXES_MAX } from "../lib/evening/draft";
import { actEvening, eveningView, hasOrder, orderItems, saveOrder, savePlainOrder, type EveningPick } from "../lib/evening/order";
import { parsePrepAnswer } from "../lib/evening/prepAnswer";
import {
  atMinute,
  cleanMinutes,
  eveningRemains,
  eveningLeft,
  eveningPhase,
  eveningPlan,
  EVENING_CANDIDATES,
  packEvening,
  repliesThatFit,
  stillMinutes,
  type EveningView,
} from "../lib/evening/rules";
import { GET as eveningGet, POST as eveningPost } from "../app/api/evening/route";
import { POST as mcpRoute } from "../app/api/mcp/route";

const BIZ = "claude-code:haruki";
const DEV = "claude-code:app-dev";
const PRIV = "claude-code:private";
/** 12/20 の時刻。サーバーの時刻帯で作る(本番は日本時間。CI は UTC) */
const at = (h: number, m = 0, day = 20) => new Date(2026, 11, day, h, m);
const DAY = "2026-12-20";
const NIGHT = at(20, 30);
const throwsWith = (fn: () => unknown, re: RegExp) => assert.throws(fn, (e: unknown) => e instanceof ValidationError && re.test(e.message));
const TABLES = ["evening_items", "evening_orders", "chief_consults", "clone_runs", "stall_items", "stall_reports", "ai_aside", "task_deps", "questions", "activity_log", "tasks"];

beforeEach(() => {
  for (const t of TABLES) getDb().run(sql.raw(`DELETE FROM ${t}`));
  setCloneModelForTest(null);
});

/** 12/20 の朝に作った物にする */
function born(id: string) {
  const iso = at(6).toISOString();
  getDb().run(sql`UPDATE tasks SET created_at = ${iso}, updated_at = ${iso} WHERE id = ${id}`);
  getDb().run(sql`UPDATE activity_log SET created_at = ${iso} WHERE task_id = ${id}`);
}
const mk = (title: string, { purpose, ...extra }: Record<string, unknown> = {}): Task => {
  const t = createTask({ title, status: "todo", assigneeType: "human", ...extra }, "human");
  if (purpose) getDb().run(sql`UPDATE tasks SET purpose = ${purpose} WHERE id = ${t.id}`);
  born(t.id);
  return t;
};
/** AI の報告を、人間が受け取る番の物 */
function reported(title: string, extra: Record<string, unknown> = {}): Task {
  const t = createTask({ title, status: "todo", assigneeType: "ai", assigneeId: BIZ, ...extra }, "human");
  claimTask(t.id, `ai:${BIZ}`);
  updateTask(t.id, { status: "doing" }, `ai:${BIZ}`);
  completeTask(t.id, "## 何の話か\n作り物の例です。\n\n## あなたの分\nあなたの分は、ありません。", `ai:${BIZ}`);
  born(t.id);
  return getTask(t.id)!;
}
function asked(title: string): Task {
  const t = createTask({ title, status: "todo", assigneeType: "ai", assigneeId: BIZ }, "human");
  askQuestion(t.id, "どちらにしますか", ["赤", "青"], `ai:${BIZ}`);
  born(t.id);
  return getTask(t.id)!;
}
const pick = (t: Task, extra: Partial<EveningPick> = {}): EveningPick => ({ taskId: t.id, kind: "hands", minutes: 30, why: "訳", first: "一歩", ...extra });
const order = (picks: EveningPick[], day = 20) => saveOrder(picks, { runId: 1, note: null }, at(17, 5, day));
const view = (now = NIGHT): EveningView => eveningView(now)!;
const ids = (v: { taskId: string }[]) => v.map((x) => x.taskId);
const itemId = (t: Task) => orderItems(DAY).find((i) => i.taskId === t.id)!.id;
const act = (a: string, t: Task, extra: Record<string, unknown> = {}, now = NIGHT) => actEvening({ act: a, id: itemId(t), ...extra }, "human", now);
const said = (id: string) =>
  getDb()
    .all<{ detail: string }>(sql`SELECT detail FROM activity_log WHERE task_id = ${id} AND action = 'comment' AND actor = 'human' ORDER BY id`)
    .map((r) => JSON.parse(r.detail) as { text: string; to?: string });

// ---- 決まり(画面とサーバーの両方が使う) ----

test("夜の区切り: 20時から 23:45 まで。終わりは 23:45 ちょうどから", () => {
  assert.deepEqual([at(19, 59), at(20), at(23, 44), at(23, 45), at(0, 10)].map(eveningPhase), ["before", "on", "on", "after", "before"]);
  assert.equal(new Date(atMinute(NIGHT, 23 * 60 + 45)).getTime(), at(23, 45).getTime());
});

const row = (name: string, minutes: number, extra: Partial<{ keep: boolean; running: boolean }> = {}) => ({ name, minutes, keep: false, running: false, ...extra });
const names = (list: { name: string }[]) => list.map((x) => x.name);

test("詰め方: 上から順に入る分だけ。期限の近い短い物の時間を先に取り、並びは変えない", () => {
  const items = [row("長い勉強", 60), row("調べ物", 40), row("申し込み", 15, { keep: true })];
  const p = packEvening(items, 80);
  assert.deepEqual(names(p.fit), ["長い勉強", "申し込み"], "申し込みの15分を先に取るので、調べ物は入らない");
  assert.deepEqual([names(p.over), p.free], [["調べ物"], 5]);
  assert.deepEqual(names(packEvening(items, 115).fit), ["長い勉強", "調べ物", "申し込み"], "ちょうど入る");
  assert.deepEqual(names(packEvening(items, 50).fit), ["申し込み"], "長い物が入らない時は、短い物だけでも出す");
  assert.deepEqual(names(packEvening([row("長い勉強", 60), row("片付け", 10)], 50).fit), ["片付け"], "入らない物を飛ばして、次を入れる");
});

test("詰め方: やっている物は、残り時間より長くても残す。時間が切れたら何も出さない", () => {
  const items = [row("片付け", 10), row("長い勉強", 60, { running: true })];
  assert.deepEqual(names(packEvening(items, 30).fit), ["長い勉強"]);
  assert.equal(packEvening(items, 30).free, 0);
  assert.deepEqual([packEvening(items, 0).fit, names(packEvening(items, 0).over)], [[], ["片付け", "長い勉強"]]);
});

test("残り時間: 今夜のほかの予定を引く。23:45 を過ぎたら 0", () => {
  const v = { untilMs: at(23, 45).getTime(), busy: [[21 * 60, 22 * 60]] as [number, number][] };
  assert.equal(eveningLeft(v, at(20, 45).getTime()), 120);
  assert.equal(eveningLeft(v, at(22, 45).getTime()), 60);
  assert.equal(eveningLeft(v, at(23, 45).getTime()), 0);
  assert.equal(eveningLeft(v, at(0, 10, 21).getTime()), 0, "日が替わっても、前の晩の画面は 0 のまま");
});

test("残り時間で返せる返事: 短い物から、入る分だけ", () => {
  const r = (name: string, minutes: number) => ({ name, minutes });
  assert.deepEqual(names(repliesThatFit([r("い", 15), r("あ", 5), r("う", 5)], 16)), ["あ", "う"]);
  assert.deepEqual(repliesThatFit([r("あ", 5)], 4), []);
});

test("やっている物の残りの分: 始めてから過ぎた分を引く。5分は残す", () => {
  const it = { minutes: 60, running: true, since: at(20).toISOString() };
  assert.deepEqual([at(20, 0), at(20, 25), at(22)].map((d) => stillMinutes(it, d.getTime())), [60, 35, 5]);
  assert.equal(stillMinutes({ ...it, running: false }, at(22).getTime()), 60);
});

test("今の時刻で詰め直す: やっている物が進んだ分だけ、次の物が入る", () => {
  const a = mk("長い勉強");
  const b = mk("調べ物");
  order([pick(a, { minutes: 180 }), pick(b, { minutes: 45 })]);
  act("run", a, {}, at(20));
  const plan = (d: Date) => eveningPlan(view(d), d.getTime());
  assert.deepEqual([ids(plan(at(20)).fit), plan(at(20)).free], [[a.id, b.id], 0]);
  assert.deepEqual([ids(plan(at(22)).fit), plan(at(22)).free], [[a.id, b.id], 0], "2時間やったので、残りは60分と45分");
  assert.deepEqual(ids(plan(at(23, 30)).fit), [a.id]);
});

test("分は、5分刻みで 5〜180 に収める", () => {
  assert.deepEqual([cleanMinutes(23, 30), cleanMinutes(1, 30), cleanMinutes(999, 30), cleanMinutes(null, 30), cleanMinutes("x", 45)], [25, 5, 180, 30, 45]);
});

// ---- 候補 ----

test("候補: 人間の番の物を、急ぐ順に。AI の担当でも、報告と質問を受け取る番の物は入れる", () => {
  const plain = mk("本棚の寸法を測る");
  const due = mk("申し込みを出す", { dueDate: DAY });
  const flag = mk("模型の続き");
  setToday(flag.id, true, "human", at(9));
  const rep = reported("教材を試す", { scheduledDate: "2026-12-19" });
  const q = asked("色を決める");
  mk("AI の仕事", { assigneeType: "ai", assigneeId: BIZ });
  const p = eveningPool(NIGHT);
  assert.deepEqual(ids(p.ready.map((x) => ({ taskId: x.task.id }))), [flag.id, due.id, rep.id, plain.id, q.id]);
  assert.deepEqual(p.ready.map((x) => x.waits), [null, null, "report", null, "question"]);
});

test("候補に入れない: 予定日が先・いつか・Inbox・他者待ち・あとで・子がある物・趣味・AI の返事待ち。前提待ちは別に返す", () => {
  mk("来週の物", { scheduledDate: "2026-12-27" });
  mk("いつかの物", { status: "backlog" });
  mk("箱の物", { status: "inbox" });
  mk("返事待ち", { waitingFor: "店の返事" });
  mk("趣味の物", { project: "hobby" });
  const parent = mk("分けた物");
  createTask({ title: "子", status: "backlog", assigneeType: "human", parentId: parent.id }, "human");
  const aside = reported("後で見る物");
  setAside(aside.id, "human", NIGHT.getTime() - 60_000);
  const replied = reported("返した物");
  addComment(replied.id, "ここを直して", "human");
  const pre = mk("先の物");
  const next = mk("後の物");
  setPrerequisites(next.id, [String(pre.seq)], "human");
  const p = eveningPool(NIGHT);
  assert.deepEqual(p.ready.map((x) => x.task.id), [pre.id]);
  assert.deepEqual(p.blocked.map((b) => [b.task.id, b.after]), [[next.id, [pre.seq]]]);
  assert.equal(p.ready[0].behind, 1);
});

test("候補: 前提や子が残っていても、AI の質問には答えられる", () => {
  const pre = mk("先の物");
  const q = asked("色を決める");
  setPrerequisites(q.id, [String(pre.seq)], "human");
  createTask({ title: "子", status: "backlog", assigneeType: "human", parentId: q.id }, "human");
  const p = eveningPool(NIGHT);
  assert.deepEqual([ids(p.ready.map((x) => ({ taskId: x.task.id }))).sort(), p.blocked], [[pre.id, q.id].sort(), []]);
});

test("候補: 秘書の回に渡すのは40件まで", () => {
  for (let i = 0; i < EVENING_CANDIDATES + 3; i++) mk(`物 ${i}`);
  assert.equal(eveningCandidates(eveningPool(NIGHT)).length, EVENING_CANDIDATES);
});

// ---- 画面の形 ----

test("画面: 20時より前は出さない。順番の無い夜も出さない。23:45 を過ぎたら終わりの形", () => {
  const t = mk("ノートを写す");
  assert.equal(eveningView(NIGHT), null);
  order([pick(t)]);
  assert.equal(eveningView(at(19, 59)), null);
  assert.equal(view().phase, "on");
  assert.equal(view(at(23, 50)).phase, "after");
  assert.equal(view().untilMs, at(23, 45).getTime());
});

test("画面: 手を動かす物・AI に答える物・選ぶ物の3つの形で出す", () => {
  const hands = mk("ノートを写す", { steps: ["ノートを開く", "写す"], purpose: "試験の準備のため", dueDate: "2026-12-21" });
  const rep = reported("教材を試す", { steps: ["教材を開く"] });
  const q = asked("色を決める");
  const think = mk("比べ方を決める");
  order([pick(hands, { first: null }), pick(rep), pick(q, { kind: "hands" }), pick(think, { kind: "think" })]);
  const c = askPrep(think.id, BIZ, "軸を2つに絞ってください", at(17, 5));
  let v = view();
  assert.deepEqual(v.items.map((i) => [i.form, i.waits]), [["hands", null], ["hands", "report"], ["pick", "question"]], "質問に答える物は、質問の所で答える");
  assert.deepEqual([v.items[0].first, v.items[0].steps, v.items[0].sub, v.items[0].keep], ["ノートを開く", ["ノートを開く", "写す"], "試験の準備のため", true]);
  assert.deepEqual([v.items[0].aiName, v.items[1].aiName], [null, "事業AI"]);
  assert.deepEqual(v.prepping, [{ id: itemId(think), taskId: think.id, seq: think.seq, title: "比べ方を決める", ask: "軸を2つに絞ってください", aiName: "事業AI", canUndo: false }]);
  answerConsult(c.id, "候補を調べた", `ai:${BIZ}`, at(18), { ask: "どの軸で比べるか", options: [{ text: "手間", note: "早い" }, { text: "費用" }], recommended: "手間", recommended_reason: "差が大きい" });
  v = view();
  assert.deepEqual(ids(v.items), [hands.id, rep.id, q.id, think.id], "答えが届いたら、秘書の並びの所に出る");
  assert.equal(v.items[3].form, "choose");
  assert.deepEqual(v.items[3].decision, { ask: "どの軸で比べるか", options: [{ text: "手間", note: "早い" }, { text: "費用", note: "" }], recommended: 0, reason: "差が大きい" });
  assert.equal(v.items[3].prepNote, "候補を調べた");
  assert.deepEqual(v.prepping, []);
});

test("画面: 下ごしらえで最初の一歩だけが決まった物は、手を動かす形で出す", () => {
  const t = mk("作り方が分からない物");
  order([pick(t, { kind: "think", first: null })]);
  const c = askPrep(t.id, BIZ, "手順にしてください", at(17));
  answerConsult(c.id, "手順にした", `ai:${BIZ}`, at(18), { first_step: "見本を1枚開く" });
  assert.deepEqual([view().items[0].form, view().items[0].first], ["hands", "見本を1枚開く"]);
});

test("画面: 昼の物・AI への返事・前提が済めば始められる物は、順番の外に出す", () => {
  const first = mk("下書きを書く");
  const next = mk("清書する");
  setPrerequisites(next.id, [String(first.seq)], "human");
  const day = mk("窓口へ行く");
  const rep = reported("文面の確かめ", { dueDate: DAY });
  const q = asked("色を決める");
  const top = reported("最優先の確かめ", { priority: 0 });
  // 今夜の順番に無い物を待っている物は、ここには出さない
  setPrerequisites(mk("別の清書").id, [String(mk("来週の下書き", { scheduledDate: "2026-12-27" }).seq)], "human");
  order([pick(first), pick(rep, { kind: "reply", minutes: 10 }), pick(day, { kind: "day" })]);
  const v = view();
  assert.deepEqual(ids(v.items), [first.id]);
  assert.deepEqual(ids(v.daytime), [day.id]);
  assert.deepEqual(v.next, [{ taskId: next.id, seq: next.seq, title: "清書する", after: "下書きを書く" }]);
  assert.deepEqual(v.replies.map((r) => [r.taskId, r.minutes, r.urgent]), [[top.id, 5, true], [rep.id, 10, true], [q.id, 5, false]], "順番の後に届いた質問も、返事に出す");
});

test("画面: 順番の後に増えた急ぐ物を、終わりに足す。急がない物は足さない", () => {
  const a = mk("ノートを写す");
  order([pick(a)]);
  mk("急がない物");
  const due = mk("今日までの物", { dueDate: DAY, estimateMin: 20 });
  const flag = mk("旗の物");
  setToday(flag.id, true, "human", at(18));
  const rep = reported("今日までの報告", { dueDate: DAY, steps: ["開く"] });
  const v = view();
  assert.deepEqual(new Set(ids(v.items).slice(1)), new Set([due.id, flag.id]));
  assert.deepEqual(v.replies.map((r) => [r.taskId, r.urgent]), [[rep.id, true]], "後から届いた AI の返事は、順番に割り込まず、急ぎの返事に出す");
  assert.equal(v.items[0].taskId, a.id);
  const added = v.items.find((i) => i.taskId === due.id)!;
  assert.deepEqual([added.minutes, added.why], [20, "締切が今日です"]);
});

test("画面: ほかの画面で済ませた物・AI に答えた物は済んだ物に。20時より前に済んだ物と、先へ延ばした物は外す", () => {
  const [a, b, early, moved, someday] = ["写す", "消した物", "昼に済んだ物", "延ばした物", "いつかへ下げた物"].map((x) => mk(x));
  const q = asked("色を決める");
  order([a, b, early, moved, someday].map((t) => pick(t)).concat(pick(q, { kind: "pick" })));
  const stampDone = (t: Task, when: Date, status: "done" | "archived" = "done") => {
    updateTask(t.id, { status }, "human");
    getDb().run(sql`UPDATE tasks SET completed_at = ${when.toISOString()}, updated_at = ${when.toISOString()} WHERE id = ${t.id}`);
  };
  stampDone(a, at(20, 10));
  stampDone(b, at(20, 12), "archived");
  stampDone(early, at(18));
  updateTask(moved.id, { scheduledDate: "2026-12-28" }, "human");
  updateTask(someday.id, { status: "backlog" }, "human");
  answerQuestion(getDb().get<{ id: number }>(sql`SELECT id FROM questions WHERE task_id = ${q.id}`)!.id, "赤", "human");
  getDb().run(sql`UPDATE tasks SET updated_at = ${at(20, 15).toISOString()} WHERE id = ${q.id}`);
  const v = view();
  assert.deepEqual(v.items, []);
  assert.deepEqual(v.done.map((d) => [d.taskId, d.text]), [[a.id, "済みました"], [b.id, "取り下げました"], [q.id, "AI に返しました"]]);
  assert.equal(orderItems(DAY).length, 3);
  assert.deepEqual(v.nights.map((n) => n.done), [false, false, false, false, false, false, true]);
  assert.deepEqual([v.nights[0].day, v.nights[6].day], ["2026-12-14", DAY]);
});

test("画面: 今夜のほかの予定の時間枠を返す。順番の物の時間枠と、昼の予定は入れない", () => {
  const a = mk("写す", { timeBlockStart: `${DAY}T21:00:00`, timeBlockEnd: `${DAY}T22:00:00`, scheduledDate: DAY });
  mk("電話の約束", { timeBlockStart: `${DAY}T22:00:00`, timeBlockEnd: `${DAY}T22:30:00`, scheduledDate: DAY, assigneeType: "ai", assigneeId: BIZ });
  mk("朝の約束", { timeBlockStart: `${DAY}T09:00:00`, timeBlockEnd: `${DAY}T10:00:00`, scheduledDate: DAY, assigneeType: "ai", assigneeId: BIZ });
  order([pick(a)]);
  assert.deepEqual(view().busy, [[1320, 1350]]);
});

// ---- 人間が押した事 ----

test("始める・いったん止める: やっている物は1つだけで、いちばん上に出る。タスクの状態は変えない", () => {
  const [a, b] = [mk("写す"), mk("組み立てる")];
  order([pick(a), pick(b)]);
  act("run", b);
  assert.deepEqual(view().items.map((i) => [i.taskId, i.running]), [[b.id, true], [a.id, false]]);
  act("run", a);
  assert.deepEqual(view().items.map((i) => [i.taskId, i.running]), [[a.id, true], [b.id, false]]);
  act("stop", a);
  assert.ok(view().items.every((i) => !i.running));
  assert.equal(getTask(a.id)!.status, "todo");
});

test("済んだ: 人間の担当の物は、タスクが完了になる。元に戻せる", () => {
  const t = mk("写す");
  order([pick(t)]);
  act("done", t);
  assert.deepEqual([getTask(t.id)!.status, getTask(t.id)!.completedBy], ["done", "human"]);
  assert.deepEqual(view().done.map((d) => [d.taskId, d.text, d.minutes, d.canUndo]), [[t.id, "済みました", 30, true]]);
  throwsWith(() => act("done", t), /もう済んでいます/);
  act("undo", t);
  assert.equal(getTask(t.id)!.status, "todo");
  assert.deepEqual([ids(view().items), view().done], [[t.id], []]);
});

test("済んだ: AI が続きをする物は、済んだ事を AI に渡し、タスクは完了にしない", () => {
  const t = reported("教材を試す", { steps: ["教材を開く"] });
  order([pick(t)]);
  act("done", t, { text: "2つ目の図で止まる所がありました" });
  assert.equal(getTask(t.id)!.status, "doing");
  assert.deepEqual(said(t.id).map((c) => c.text), ["今夜の分は、済みました。\n2つ目の図で止まる所がありました"]);
  assert.deepEqual(view().done.map((d) => [d.text, d.canUndo]), [["事業AIに、済んだ事を渡しました", false]]);
  assert.deepEqual(ids(view().replies), [], "AI の返事待ちなので、返事の欄に出ない");
  addComment(t.id, "見ました。次の段を書きました", `ai:${BIZ}`);
  assert.deepEqual(ids(view().replies), [t.id], "AI が答えたら、返事の欄に出る");
});

test("済んだ: 画面を開いた後に AI へ渡した物も、人間のタスクとして完了にしない", () => {
  const t = mk("教材を試す");
  order([pick(t)]);
  updateTask(t.id, { assigneeType: "ai", assigneeId: BIZ }, "human");
  act("done", t);
  assert.equal(getTask(t.id)!.status, "todo");
  assert.deepEqual(said(t.id).map((c) => c.text).slice(-1), ["今夜の分は、済みました。"]);
});

test("済んだ: AI の質問が開いている物は、質問に答えてもらう", () => {
  const q = asked("色を決める");
  order([pick(q, { kind: "pick" })]);
  throwsWith(() => act("done", q), /質問を開いて/);
});

const prepped = (t: Task) => {
  const c = askPrep(t.id, BIZ, "軸を絞ってください", at(17));
  answerConsult(c.id, "調べた", `ai:${BIZ}`, at(18), { ask: "どの軸で比べるか", options: [{ text: "手間" }, { text: "費用" }], recommended: "手間", recommended_reason: "差が大きい" });
};

test("選ぶ: 決めた事をタスクに書き、下ごしらえをした AI に届く。自分の答えも書ける", () => {
  const [a, b] = [mk("比べ方を決める"), mk("名前を決める")];
  order([pick(a, { kind: "think" }), pick(b, { kind: "think" })]);
  prepped(a);
  prepped(b);
  act("choose", a, { option: 1 });
  assert.deepEqual(said(a.id), [{ text: "決めました: どの軸で比べるか\n→ 費用", to: BIZ }]);
  assert.ok(sessionView(`ai:${BIZ}`).buckets.needsResponse.some((v) => v.id === a.id), "AI の返信待ちに届く");
  assert.equal(getTask(a.id)!.status, "todo", "決めただけでは、完了にしない");
  throwsWith(() => act("choose", b, {}), /選択肢を選ぶか/);
  throwsWith(() => act("choose", b, { option: 5 }), /その選択肢はありません/);
  act("choose", b, { text: "どちらでもない" });
  assert.equal(said(b.id)[0].text, "決めました: どの軸で比べるか\nどちらでもない");
  assert.deepEqual(view().done.map((d) => d.text), ["「費用」に決め、事業AIに渡しました", "「自分の答え」に決め、事業AIに渡しました"]);
  // 次の夜は、使った下ごしらえを出さない
  order([pick(a, { kind: "think" })], 21);
  assert.deepEqual([view(at(20, 30, 21)).items, ids(view(at(20, 30, 21)).prepping)], [[], [a.id]]);
});

test("考えが要る: どこで止まったかを添えて AI の下ごしらえに回し、今夜は次へ進む。元に戻せる", () => {
  const [a, b] = [mk("設計をまとめる", { project: "my-todo-app" }), mk("写す")];
  order([pick(a), pick(b)]);
  act("run", a);
  act("stuck", a, { reason: "材料が、足りない", text: "寸法が分からない" });
  const v = view();
  assert.deepEqual([ids(v.items), ids(v.prepping), v.prepping[0].aiName], [[b.id], [a.id], "開発AI"]);
  const [c] = consultsForAi(`ai:${DEV}`, NIGHT);
  assert.equal(c.kind, "prep");
  assert.equal(v.prepping[0].canUndo, true);
  assert.match(c.question, /止まりました\(材料が、足りない\)。本人の一言: 寸法が分からない。/);
  act("undo", a);
  assert.deepEqual([ids(view().items), consultsForAi(`ai:${DEV}`, NIGHT)], [[a.id, b.id], []]);
  throwsWith(() => act("stuck", a, { text: "あ".repeat(201) }), /200字まで/);
});

test("今夜はやらない・これを先にやる・今夜は休む", () => {
  const [a, b, c] = [mk("写す"), mk("組み立てる"), mk("片付ける")];
  order([pick(a), pick(b), pick(c)]);
  act("later", a);
  assert.deepEqual([ids(view().items), ids(view().later)], [[b.id, c.id], [a.id]]);
  act("undo", a);
  assert.deepEqual(ids(view().items), [a.id, b.id, c.id]);
  act("run", a);
  act("first", c);
  assert.deepEqual(ids(view().items), [c.id, a.id, b.id]);
  assert.ok(orderItems(DAY).find((i) => i.taskId === c.id)!.moved, "秘書が、次の晩に読む");
  actEvening({ act: "rest" }, "human", NIGHT);
  assert.equal(view().rest, true);
  actEvening({ act: "wake" }, "human", NIGHT);
  assert.equal(view().rest, false);
});

test("押せるのは人間だけ。今夜の物だけ。知らない act は断る", () => {
  const t = mk("写す");
  order([pick(t)]);
  throwsWith(() => actEvening({ act: "run", id: itemId(t) }, `ai:${DEV}`, NIGHT), /人間だけ/);
  throwsWith(() => actEvening({ act: "run", id: 99999 }, "human", NIGHT), /見つかりません/);
  throwsWith(() => actEvening({ act: "run", id: itemId(t) }, "human", at(20, 30, 21)), /見つかりません/);
  throwsWith(() => act("jump", t), /act が正しくありません/);
  throwsWith(() => act("undo", t), /元に戻せる物がありません/);
});

test("今夜の順番が残っている(AI の画面の上に1行を出す): 夜の間で、時間に入る物がある時だけ", () => {
  const t = mk("写す");
  order([pick(t, { minutes: 60 })]);
  assert.equal(eveningRemains(view(), NIGHT.getTime()), true);
  assert.equal(eveningRemains(null, NIGHT.getTime()), false);
  assert.equal(eveningRemains(view(at(23)), at(23).getTime()), false, "残り45分に、60分の物は入らない");
  assert.equal(eveningRemains({ ...view(), rest: true }, NIGHT.getTime()), false);
  assert.equal(eveningRemains(view(at(23, 50)), at(23, 50).getTime()), false);
  act("done", t);
  assert.equal(eveningRemains(view(), NIGHT.getTime()), false);
});

// ---- 秘書の見立てが無い夜 ----

test("見立てが無い夜: 日付と旗から分かる順に、分かる訳だけで並べる", () => {
  const due = mk("申し込みを出す", { dueDate: "2026-12-18", estimateMin: 10 });
  const plain = mk("本棚の寸法を測る", { steps: ["巻き尺を出す"] });
  const rep = reported("文面の確かめ");
  const done = reported("教材を試す", { steps: ["教材を開く"], scheduledDate: DAY });
  assert.equal(savePlainOrder("作れませんでした", at(20)), true);
  assert.equal(savePlainOrder("もう1回", at(21)), false, "その日の順番は1つだけ");
  const v = view();
  assert.equal(v.note, "作れませんでした");
  assert.deepEqual(v.items.map((i) => [i.taskId, i.minutes, i.why, i.first]), [
    [due.id, 10, "締切 12/18 を過ぎています", null],
    [done.id, 30, "予定日が今日です", "教材を開く"],
    [plain.id, 30, null, "巻き尺を出す"],
  ]);
  assert.deepEqual(ids(v.replies), [rep.id]);
});

// ---- 下ごしらえの答え ----

test("下ごしらえの答え: 選ぶだけの形か、最初の一歩。文だけの答えは断る", () => {
  const ok = { ask: "どちら", options: [{ text: "あ" }, { text: "い" }] };
  assert.deepEqual(parsePrepAnswer(ok), { decision: { ask: "どちら", options: [{ text: "あ", note: "" }, { text: "い", note: "" }], recommended: null, reason: null }, first: null });
  assert.deepEqual(parsePrepAnswer({ first_step: "開く" }), { decision: null, first: "開く" });
  assert.deepEqual(parsePrepAnswer({ ask: "どちら", options: ["あ", "い"] }).decision!.options.map((o) => o.text), ["あ", "い"]);
  for (const [bad, re] of [
    [undefined, /ask と options/],
    [{ ask: "どちら" }, /2〜3つ/],
    [{ ask: "どちら", options: [{ text: "あ" }] }, /2〜3つ/],
    [{ ask: "どちら", options: ["あ", "い", "う", "え"] }, /2〜3つ/],
    [{ ask: "どちら", options: ["あ", "あ"] }, /同じ文/],
    [{ ...ok, recommended: "う", recommended_reason: "訳" }, /選択肢の1つと同じ/],
    [{ ...ok, recommended: "あ" }, /訳\(recommended_reason\)/],
    [{ ask: "あ".repeat(61), options: ["あ", "い"] }, /60字まで/],
  ] as [unknown, RegExp][])
    throwsWith(() => parsePrepAnswer(bad), re);
});

test("下ごしらえの頼み: 7日待つ。止まった訳を聞く往復とは別に数える。頼み直すと、答えの無い前の頼みは消える", () => {
  const t = mk("設計をまとめる", { scheduledDate: "2026-12-18" });
  const old = askPrep(t.id, BIZ, "前の頼み", at(17));
  const c = askPrep(t.id, BIZ, "新しい頼み", at(18));
  assert.equal(lastPrep(t.id, NIGHT)!.id, c.id);
  assert.deepEqual(consultsForAi(`ai:${BIZ}`, at(18, 0, 26)).map((x) => x.id), [c.id], "36時間を過ぎても、7日までは出す");
  assert.deepEqual(consultsForAi(`ai:${BIZ}`, at(18, 0, 28)), []);
  assert.ok(!consultsForAi(`ai:${BIZ}`, at(18)).some((x) => x.id === old.id));
  assert.deepEqual(consultsOf(t.id), [], "止まった訳の往復には入れない");
  addComment(t.id, "見ました", `ai:${BIZ}`);
  const noon = new Date("2026-12-20T17:30:00+09:00");
  assert.equal(askConsults(stalledTasks(noon), noon).length, 1, "下ごしらえを頼んでいても、止まった訳は聞ける");
  throwsWith(() => answerConsult(c.id, "調べた", `ai:${BIZ}`, at(18)), /ask と options/);
  assert.equal(lastPrep(t.id, NIGHT)!.answer, null, "断った答えは残さない");
});

// ---- 秘書の回 ----

const raw = (t: Task, extra: Record<string, unknown> = {}) => ({ seq: t.seq, kind: "hands", minutes: 30, why: "締切が近い", first: "開く", ask: "", ...extra });

test("秘書に渡す文: 候補の様子・前の晩・先にした物・下ごしらえ・決まりを入れる", () => {
  const t = mk("設計をまとめる", { steps: ["紙を出す"], dueDate: "2026-12-22", purpose: "棚を作るため", description: "寸法は未定" });
  setToday(t.id, true, "human", at(9));
  order([pick(t)], 18);
  getDb().run(sql`UPDATE evening_items SET state = 'later', moved = 1`);
  const c = askPrep(t.id, BIZ, "寸法の案を", at(17, 0, 19));
  const text = () => eveningContext(at(17), eveningCandidates(eveningPool(at(17))));
  for (const s of [`### #${t.seq} 設計をまとめる`, "締切 2026-12-22", "「今日やる」の旗", "目的: 棚を作るため", "1. 紙を出す", "寸法は未定", "1晩載せた・「今夜はやらない」が1回・人間が先にした事が1回", "まだ答えがない", `2026-12-18: #${t.seq}`])
    assert.ok(text().includes(s), s);
  answerConsult(c.id, "調べた", `ai:${BIZ}`, at(18, 0, 19), { ask: "幅はどちら", options: ["60", "80"] });
  assert.ok(text().includes("「幅はどちら」を選ぶだけ"));
});

test("秘書の答え: 並べた順に残し、考えが要る物は担当の AI に下ごしらえを頼む(1日3件まで)", () => {
  const list = Array.from({ length: 6 }, (_, i) => mk(`物 ${i}`));
  const cand = eveningCandidates(eveningPool(at(17)));
  const items = [raw(list[5]), ...list.slice(0, 4).map((t) => raw(t, { kind: "think", first: "", ask: `案を出して ${t.seq}` })), raw(list[4], { kind: "day", why: "", first: "", minutes: 7 })];
  const r = acceptEvening({ items }, cand, 9, 0, at(17));
  assert.deepEqual([r.done, r.count, r.preps], [true, 6, 3]);
  assert.deepEqual(orderItems(DAY).map((i) => [i.taskId, i.kind]), [[list[5].id, "hands"], ...list.slice(0, 4).map((t) => [t.id, "think"]), [list[4].id, "day"]]);
  assert.equal(orderItems(DAY)[5].minutes, 5);
  assert.deepEqual(consultsForAi(`ai:${BIZ}`, at(18)).map((c) => c.question), list.slice(0, 3).map((t) => `案を出して ${t.seq}`));
  assert.equal(acceptEvening({ items }, cand, 9, 0, at(18)).count, 0, "その日の順番は1つだけ");
});

test("秘書の答え: 下ごしらえの答えを待っている物と、使える答えがある物には、重ねて頼まない", () => {
  const [wait, ready] = [mk("設計をまとめる"), mk("色を決める")];
  const c = askPrep(wait.id, BIZ, "前の晩の頼み", at(21, 0, 19));
  answerConsult(askPrep(ready.id, BIZ, "色の案を", at(21, 0, 19)).id, "調べた", `ai:${BIZ}`, at(22, 0, 19), { ask: "どの色", options: ["赤", "青"] });
  const items = [wait, ready].map((t) => raw(t, { kind: "think", first: "", ask: "新しい頼み" }));
  assert.equal(acceptEvening({ items }, eveningCandidates(eveningPool(at(17))), 9, 0, at(17)).preps, 0);
  assert.equal(lastPrep(wait.id, NIGHT)!.id, c.id);
});

test("秘書の答え: 形の違う物は、訳を返して直させる。2回を超えたら、合う物だけを受け取り、残りは終わりに並べる", () => {
  const [a, b] = [mk("写す"), mk("組み立てる")];
  const rep = reported("文面の確かめ");
  const cand = eveningCandidates(eveningPool(at(17)));
  const bad = { items: [raw(a), raw(b, { kind: "reply" }), raw(rep, { kind: "think", ask: "" }), { ...raw(a), seq: 9999 }, raw(a)] };
  const r = acceptEvening(bad, cand, 9, 0, at(17));
  assert.deepEqual([r.isError, r.done, hasOrder(DAY)], [true, false, false]);
  for (const s of [`#${b.seq}: 人間の担当の物です`, "#9999: 一覧に無い番号", `#${a.seq}: 同じ番号を2回`]) assert.ok(r.content.includes(s), s);
  assert.ok(!r.content.includes(`#${rep.seq}`), "AI の報告が来ている物の think は、選ぶ物と読み替える");
  assert.match(acceptEvening({ items: [raw(a)] }, cand, 9, 0, at(17)).content, new RegExp(`見分けていない物があります: .*#${b.seq}`));
  for (const x of [{ why: "" }, { first: "" }, { why: "あ".repeat(61) }, { kind: "think", ask: "" }, { kind: "nap" }]) assert.equal(acceptEvening({ items: [raw(a, x), raw(b), raw(rep, { kind: "reply" })] }, cand, 9, 0, at(17)).isError, true, JSON.stringify(x));
  assert.equal(acceptEvening({ items: [] }, cand, 9, EVENING_FIXES_MAX, at(17)).done, false, "1件も合わなければ、受け取らない");
  assert.equal(acceptEvening(bad, cand, 9, EVENING_FIXES_MAX, at(17)).done, true);
  assert.deepEqual(orderItems(DAY).map((i) => [i.taskId, i.kind]), [[a.id, "hands"], [rep.id, "pick"], [b.id, "hands"]]);
});

const USAGE = { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
const reply = (input: unknown): ModelReply =>
  ({ content: [{ type: "tool_use", id: "t1", name: "propose_evening", input }], stop_reason: "tool_use", model: "claude-opus-5-6", usage: USAGE }) as unknown as ModelReply;

test("回: 17時から、1日に1回。並べる物が無い日と、もう順番がある日は動かさない", async () => {
  assert.equal(eveningDue(at(17)), false, "並べる物が無い");
  const t = mk("写す");
  assert.deepEqual([eveningDue(at(16, 59)), eveningDue(at(17)), eveningDue(at(23, 45))], [false, true, false]);
  getDb().run(sql`INSERT INTO meta (key, value) VALUES ('evening.off', '1')`);
  assert.equal(eveningDue(at(17)), false, "使わない印がある間は、作らない");
  getDb().run(sql`DELETE FROM meta WHERE key = 'evening.off'`);
  const sent: { tools: string[]; text: string }[] = [];
  const call: ModelCall = async (p) => {
    sent.push({ tools: (p.tools as { name: string }[]).map((x) => x.name), text: JSON.stringify(p.messages) });
    return reply({ items: [raw(t)] });
  };
  setCloneModelForTest(call);
  assert.equal(kickHourly(at(17), { evenInTests: true }), true);
  await hourlyInFlight();
  const run = listRuns(20).find((r) => r.kind === "evening")!;
  assert.deepEqual([run.status, run.summary], ["ok", "今夜の順番に、1件を並べました。"]);
  assert.ok(sent.some((s) => s.tools.join() === "propose_evening" && s.text.includes("写す")));
  assert.equal(view().items[0].why, "締切が近い");
  assert.equal(eveningDue(at(18)), false);
});

test("回: 失敗したら、もう1回試す。2回失敗した時と、20時を過ぎた時は、分かる順だけを出す。鍵が無い日も出す", async () => {
  mk("写す");
  const boom: ModelCall = async () => {
    throw new Error("boom");
  };
  setCloneModelForTest(boom);
  await runHourlyEvening(at(17));
  assert.equal(hasOrder(DAY), false, "1回目の失敗では、まだ出さない");
  await runHourlyEvening(at(18));
  assert.match(view().note!, /日付と旗から分かる順/);
  for (const x of ["evening_items", "evening_orders", "clone_runs"]) getDb().run(sql.raw(`DELETE FROM ${x}`));
  await runHourlyEvening(at(20, 5));
  assert.equal(hasOrder(DAY), true, "20時を過ぎていれば、1回で出す");
  for (const x of ["evening_items", "evening_orders", "clone_runs"]) getDb().run(sql.raw(`DELETE FROM ${x}`));
  setCloneModelForTest(null);
  const [run] = await runHourlyEvening(at(17));
  assert.deepEqual([run.status, hasOrder(DAY)], ["skipped", true]);
});

test("20時を過ぎて順番が無い時、画面から作り始める。自分から動かさない所では、分かる順だけを残す", () => {
  assert.equal(startEvening(NIGHT), false, "並べる物が無い");
  mk("写す");
  assert.equal(startEvening(NIGHT), false);
  assert.equal(hasOrder(DAY), true);
});

test("決まり文と道具: 全部を1回ずつ書かせ、名前を書かない", () => {
  assert.deepEqual(EVENING_TOOLS.map((t) => t.name), ["propose_evening"]);
  for (const s of ["一覧の全部を書く", "人間を責めない", "必ず従う", "propose_evening"]) assert.ok(CLONE_EVENING_SYSTEM.includes(s), s);
  assert.ok(!/haruki|ハルキ/i.test(CLONE_EVENING_SYSTEM + JSON.stringify(PROPOSE_EVENING)));
});

test("窓の秘書が読む行: 今夜の順番を、上から順に", () => {
  const [a, b, c] = [mk("写す"), mk("設計"), mk("窓口")];
  assert.deepEqual(eveningLines(NIGHT), []);
  order([pick(a), pick(b, { kind: "think" }), pick(c, { kind: "day" })]);
  act("run", a);
  assert.deepEqual(eveningLines(NIGHT), ["今夜の順番(ホームの頭に20時から出る):", `1. #${a.seq} 写す / 30分 / 訳 / やっている`, `2. #${b.seq} 設計 / 30分 / AI が下ごしらえ中 / 訳`]);
});

// ---- 口 ----

const req = (body?: unknown, ai = false) =>
  new NextRequest("http://localhost/api/evening", {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", ...(ai ? { authorization: "Bearer sk-1759", "x-actor-id": DEV } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

test("口: 人間の画面だけ。鍵なし(鍵のある環境)は 401、AI の鍵は 403。断る時は 400 で訳を返す", async () => {
  process.env.API_TOKEN = "sk-1759";
  process.env.APP_PASSWORD = "pw-1759";
  try {
    assert.equal((await eveningGet(req())).status, 401);
    assert.equal((await eveningPost(req({ act: "rest" }))).status, 401);
    assert.equal((await eveningGet(req(undefined, true))).status, 403);
    assert.equal((await eveningPost(req({ act: "rest" }, true))).status, 403);
  } finally {
    delete process.env.API_TOKEN;
    delete process.env.APP_PASSWORD;
  }
  const res = await eveningGet(req());
  assert.deepEqual([res.status, await res.json()], [200, { evening: null }]);
  const bad = await eveningPost(req({ act: "run", id: 1 }));
  assert.equal(bad.status, 400);
  assert.match(((await bad.json()) as { error: string }).error, /見つかりません/);
});

test("answer_secretary: 下ごしらえを prep で渡すと、順番に出る。start_session に答え方が出る", async () => {
  const t = mk("比べ方を決める");
  const c = askPrep(t.id, DEV, "軸を絞ってください", new Date());
  const rpc = async (name: string, args: Record<string, unknown>) => {
    process.env.API_TOKEN = "sk-1759";
    try {
      const res = await mcpRoute(
        new NextRequest("http://localhost/api/mcp", {
          method: "POST",
          headers: { authorization: "Bearer sk-1759", "x-actor-id": DEV, "content-type": "application/json", accept: "application/json, text/event-stream" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
        })
      );
      const body = await res.text();
      const data = JSON.parse(body.includes("data:") ? body.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).filter(Boolean).pop()! : body) as { result: { isError?: boolean; content: { text: string }[] } };
      return { isError: !!data.result.isError, text: data.result.content[0].text };
    } finally {
      delete process.env.API_TOKEN;
    }
  };
  const s = await rpc("start_session", {});
  assert.match(s.text, /"kind": ?"prep"/);
  assert.match(s.text, /選ぶだけ|15分で決められる形/);
  assert.equal((await rpc("answer_secretary", { consult_id: c.id, answer: "調べた" })).isError, true);
  assert.equal((await rpc("answer_secretary", { consult_id: c.id, answer: "調べた", prep: { ask: "どちら", options: [{ text: "あ" }, { text: "い", note: "早い" }] } })).isError, false);
  assert.equal(lastPrep(t.id)!.prep!.decision!.options[1].note, "早い");
});

/**
 * 今日やるの候補(#1781)。アプリが気づいた物を、今日やるの中に3件まで出す。
 * - 訳は3つ: 前に決めて、残った物 / 締切が今日か、過ぎた物 / 止まっている物
 * - 人間が今日、自分で動かせる物だけを出す。旗は、人間が押した時だけ付く
 * - 「きょうは出さない」は、次の朝4時まで効く。20時から朝4時までは、候補を出さない
 * 題名は作り物
 */
import "./setup";
import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { createTask, getTask, getTaskActivity, updateTask, ValidationError, type Task } from "../lib/tasks";
import { askQuestion } from "../lib/questions";
import { setPrerequisites } from "../lib/deps";
import { setAside } from "../lib/aside";
import { pickToday, setToday, toggleTodayNo } from "../lib/todayMark";
import { skipCand, todayCands, waitDays, withWaitDays } from "../lib/todayCands";
import { candHours, carriedWhy, daysFrom, dueWhy, pickCands, waitIsNear, waitWhy } from "../lib/todayCandRules";
import { answerStall, saveReport, stallReport } from "../lib/chief/stallReport";
import type { Stalled } from "../lib/chief/stall";
import { stallSameAsFlag } from "../lib/chief/stallRules";
import { WaitingLine } from "../components/TurnInfo";
import type { ApiTask } from "../components/types";
import { GET as todayGet, POST as todayPost } from "../app/api/today/route";
import { GET as tasksGet } from "../app/api/tasks/route";

process.env.TZ = "Asia/Tokyo";
const DAY = "2026-12-20";
const jst = (hour: number, day = DAY) => new Date(`${day}T${String(hour).padStart(2, "0")}:00:00+09:00`);
const NOON = jst(12);
const TABLES = ["stall_items", "stall_reports", "ai_aside", "task_deps", "questions", "activity_log", "tasks"];
beforeEach(() => {
  for (const t of TABLES) getDb().run(sql.raw(`DELETE FROM ${t}`));
});
afterEach(() => mock.timers.reset());

const at = <T,>(now: Date, run: () => T): T => {
  mock.timers.enable({ apis: ["Date"], now });
  try {
    return run();
  } finally {
    mock.timers.reset();
  }
};
const mk = (title: string, extra: Record<string, unknown> = {}, when = jst(9, "2026-12-10"), actor = "human"): Task => at(when, () => createTask({ title, status: "todo", assigneeType: "human", ...extra }, actor));
const due = (title: string, dueDate = DAY, extra: Record<string, unknown> = {}) => mk(title, { dueDate, ...extra });
/** 前の日に旗を付けたまま残った物 */
const flagged = (title: string, day: string, extra: Record<string, unknown> = {}) => {
  const t = mk(title, extra);
  setToday(t.id, true, "human", jst(9, day));
  return t;
};
const titles = (now = NOON) => todayCands(now)!.items.map((c) => c.title);
const total = (now = NOON) => todayCands(now)!.total;
/** 朝の報告。facts は、数えて分かる訳の1行 */
const report = (list: Task[], extra: Record<string, unknown> = {}, now = jst(5)) =>
  saveReport({ aiOnly: 0, waiting: 0 }, list.map((task) => ({ s: { task, line: `訳 ${task.title}` } as unknown as Stalled, ...extra })), { runId: 1, note: null }, now);
const req = (body?: object, headers: Record<string, string> = {}) =>
  new NextRequest("http://127.0.0.1/api/today", body ? { method: "POST", body: JSON.stringify(body), headers } : { headers });

// ---- 決まり ----

test("訳ごとの先頭を1件ずつ取り、空きがあれば、訳の順に続きで埋める", () => {
  assert.deepEqual(pickCands([["a1", "a2"], ["b1", "b2"], ["c1"]]), ["a1", "b1", "c1"]);
  assert.deepEqual(pickCands([["a1", "a2", "a3"], [], ["c1"]]), ["a1", "c1", "a2"]);
  assert.deepEqual(pickCands([[], ["b1", "b2", "b3", "b4"], []]), ["b1", "b2", "b3"]);
  assert.deepEqual(pickCands([[], [], []]), []);
});

test("候補を出すのは、朝4時から20時まで", () => {
  assert.equal(candHours(jst(3)), false);
  assert.equal(candHours(jst(4)), true);
  assert.equal(candHours(jst(19)), true);
  assert.equal(candHours(jst(20)), false);
  due("鉢を植え替える");
  assert.equal(todayCands(jst(20)), null, "夜は、今夜の順番が選ぶ");
  assert.equal(todayCands(jst(2)), null);
  assert.equal(todayCands(jst(5))!.total, 1, "朝の報告が出る7時より前でも、締切の物は出す");
});

test("訳の文と、日の数え方", () => {
  assert.equal(daysFrom("2026-12-30", "2027-01-02"), 3);
  assert.equal(carriedWhy("2026-12-09"), "12/9 に決めて、残っています");
  assert.equal(dueWhy(DAY, DAY), "締切は今日です");
  assert.equal(dueWhy("2026-12-18", DAY), "締切を2日過ぎています");
  assert.equal(waitWhy(20, "2027-01-02", "2026-12-28"), "相手を待って20日。締切は 1/2 です");
  assert.equal(waitWhy(3, DAY, DAY), "相手を待って3日。締切は今日です");
  // 待ちの物は、締切が来たか、長く待っていて締切が近い時だけ
  assert.equal(waitIsNear(0, DAY, DAY), true);
  assert.equal(waitIsNear(7, "2026-12-22", DAY), false, "待ちが短い");
  assert.equal(waitIsNear(8, "2026-12-22", DAY), true);
  assert.equal(waitIsNear(8, "2026-12-27", DAY), true, "7日先まで");
  assert.equal(waitIsNear(8, "2026-12-28", DAY), false, "締切が遠い");
  assert.equal(waitIsNear(30, null, DAY), false, "締切が無い");
});

// ---- 集める ----

test("3つの訳から1件ずつ出し、残りは件数だけ", () => {
  flagged("本棚を直す", "2026-12-18");
  const stuck = mk("旅の行き先を選ぶ", { scheduledDate: "2026-12-15" });
  due("回覧板を回す");
  due("切手を買う", "2026-12-17");
  report([stuck]);
  const c = todayCands(NOON)!;
  assert.deepEqual(
    c.items.map((x) => [x.kind, x.title, x.why]),
    [
      ["carried", "本棚を直す", "12/18 に決めて、残っています"],
      ["due", "切手を買う", "締切を3日過ぎています"],
      ["stuck", "旅の行き先を選ぶ", "訳 旅の行き先を選ぶ"],
    ]
  );
  assert.equal(c.total, 4);
  assert.equal(c.items[2].stall?.taskId, stuck.id, "朝の報告の物は、訳と案を開ける");
  assert.equal(c.items[0].stall, null);
});

test("前に決めて残った物: 新しい日から。14日より前・済んだ物・予定日が先の物・自動の旗は出さない", () => {
  flagged("古い約束", "2026-12-05");
  flagged("ふちの約束", "2026-12-06");
  flagged("きのうの約束", "2026-12-19");
  const done = flagged("済んだ約束", "2026-12-19");
  updateTask(done.id, { status: "done" }, "human");
  flagged("先に延ばした約束", "2026-12-19", { scheduledDate: "2026-12-25" });
  const auto = flagged("毎朝の体操", "2026-12-19");
  getDb().run(sql`UPDATE tasks SET today_by = 'auto' WHERE id = ${auto.id}`);
  assert.deepEqual(titles(), ["きのうの約束", "ふちの約束"]);
});

test("前に決めて残った物は、同じ日の中では、番号の順・旗を付けた順に並べる", () => {
  const a = flagged("一番目に旗", "2026-12-19");
  const b = flagged("二番目に旗", "2026-12-19");
  const c = flagged("番号の付いた物", "2026-12-19");
  getDb().run(sql`UPDATE tasks SET today_at = '2026-12-19T01:00:00Z' WHERE id = ${a.id}`);
  getDb().run(sql`UPDATE tasks SET today_at = '2026-12-19T02:00:00Z' WHERE id = ${b.id}`);
  toggleTodayNo(c.id, "human", jst(10, "2026-12-19"));
  assert.deepEqual(titles(), ["番号の付いた物", "一番目に旗", "二番目に旗"]);
});

test("締切の物は、古い締切・優先度・番号の順。締切が明日の物は出さない", () => {
  due("今日 ふつう", DAY, { priority: 2 });
  due("今日 急ぎ", DAY, { priority: 0 });
  due("きのうまで", "2026-12-19", { priority: 3 });
  due("明日まで", "2026-12-21");
  assert.deepEqual(titles(), ["きのうまで", "今日 急ぎ", "今日 ふつう"]);
  assert.equal(total(), 3);
});

test("人間が今日、自分で動かせない物は出さない", () => {
  due("AI の仕事", DAY, { assigneeType: "ai" });
  const pre = mk("先にやる事");
  setPrerequisites(due("前の物が済んでいない").id, [pre.id], "human");
  const asked = due("質問の答えを待つ物", DAY, { assigneeType: "ai", assigneeId: "claude-code:app-dev" });
  askQuestion(asked.id, "赤と青のどちらですか", ["赤", "青"], "ai:claude-code:app-dev");
  const askedMine = due("自分の担当で、AI が聞いている物");
  askQuestion(askedMine.id, "いつにしますか", ["今週", "来週"], "ai:claude-code:app-dev");
  const reported = due("AI が報告した物");
  getDb().run(sql`UPDATE tasks SET reported_at = '2026-12-19T00:00:00Z', status = 'doing' WHERE id = ${reported.id}`);
  const later = due("あとで見る物");
  setAside(later.id, "human", NOON.getTime() - 60_000);
  due("毎日の繰り返し", DAY, { recur: "day" });
  updateTask(due("取り下げた物").id, { status: "archived" }, "human");
  const flag = due("もう決めた物");
  setToday(flag.id, true, "human", NOON);
  assert.deepEqual(titles(), []);
  assert.equal(total(), 0);
  // 週に1回の繰り返しは、毎日の物ではないので出す
  due("週に1回の掃除", DAY, { recur: "week" });
  assert.deepEqual(titles(), ["週に1回の掃除"]);
});

test("AI が毎日作る物は、締切を過ぎても候補に出し直さない", () => {
  for (const d of ["17", "18", "19"]) mk(`朝の便り 12/${d}`, { dueDate: `2026-12-${d}` }, jst(6, `2026-12-${d}`), "ai:claude-code:news");
  mk("便りの棚を作る", { dueDate: "2026-12-19" }, jst(6, "2026-12-19"), "ai:claude-code:news");
  assert.deepEqual(titles(), ["便りの棚を作る"]);
});

test("相手を待つ物は、締切が近い時だけ、待った日数と一緒に出す", () => {
  const long = mk("招待の返事を待つ", { waitingFor: "幹事の返事", dueDate: "2026-12-25" }, jst(9, "2026-12-01"));
  mk("遠い締切の返事を待つ", { waitingFor: "窓口", dueDate: "2027-02-01" }, jst(9, "2026-12-01"));
  mk("待ち始めたばかり", { waitingFor: "店", dueDate: "2026-12-22" }, jst(9, "2026-12-19"));
  assert.deepEqual(todayCands(NOON)!.items.map((c) => [c.kind, c.title, c.why]), [["stuck", "招待の返事を待つ", "相手を待って19日。締切は 12/25 です"]]);
  // 待つ相手を書き直した日から数え直す。ほかの更新では、数え直さない
  at(jst(9, "2026-12-15"), () => updateTask(long.id, { description: "メモを足した" }, "ai:claude-code:app-dev"));
  assert.equal(waitDays(NOON).get(long.id), 19);
  at(jst(9, "2026-12-18"), () => updateTask(long.id, { waitingFor: "会場の返事" }, "human"));
  assert.equal(waitDays(NOON).get(long.id), 2);
  assert.deepEqual(titles(), []);
});

test("朝の報告の物は、どの訳でも先に出す。AI の担当や質問待ちの物も、報告に載れば出す", () => {
  due("きのうまで", "2026-12-19");
  const first = due("報告に載った、今日までの物");
  const ai = mk("AI が答えを待つ物", { assigneeType: "ai", assigneeId: "claude-code:app-dev" });
  report([ai, first]);
  const c = todayCands(NOON)!;
  assert.deepEqual(c.items.map((x) => [x.kind, x.title]), [["due", "報告に載った、今日までの物"], ["stuck", "AI が答えを待つ物"], ["due", "きのうまで"]]);
  assert.equal(c.items[0].why, "締切は今日です", "締切の物は、締切を訳にする");
  assert.ok(c.items[0].stall, "それでも、訳と案は開ける");
  // 7時より前は、朝の報告を出さない
  assert.deepEqual(titles(jst(5)), ["きのうまで", "報告に載った、今日までの物"]);
});

test("朝の報告に答えると、候補から外れ、元に戻せる", () => {
  const t = mk("古い箱を片付ける");
  report([t], { plan: "rest", why: "急がない" });
  const id = todayCands(NOON)!.items[0].stall!.id;
  answerStall(id, "use", undefined, "human", NOON);
  let c = todayCands(NOON)!;
  assert.deepEqual([c.items.length, c.total], [0, 0]);
  assert.deepEqual(c.answered.map((it) => [it.taskId, it.outcome, it.canUndo]), [[t.id, "used", true]]);
  answerStall(id, "undo", undefined, "human", NOON);
  c = todayCands(NOON)!;
  assert.equal(c.items[0]?.title, "古い箱を片付ける");
  assert.deepEqual(c.answered, []);
  // 答える前に済んだ物は、答えた物に入れない
  updateTask(t.id, { status: "done" }, "human");
  assert.equal(stallReport(NOON)!.items[0].outcome, "closed");
  c = todayCands(NOON)!;
  assert.deepEqual([c.items, c.answered], [[], []]);
});

// ---- 押す ----

test("きょうは出さない: 次の朝4時まで出さず、次の候補が出る。戻すと、また出る。更新には数えない", () => {
  const a = due("一つ目", "2026-12-17");
  due("二つ目", "2026-12-18");
  const before = getTask(a.id)!;
  const logs = getTaskActivity(a.id).length;
  assert.equal(skipCand(a.id, true, "human", NOON), true);
  assert.deepEqual(titles(), ["二つ目"]);
  assert.equal(total(), 1);
  assert.deepEqual(titles(jst(5, "2026-12-21")), ["一つ目", "二つ目"], "次の朝は、また出る");
  assert.equal(skipCand(a.id, false, "human", NOON), true);
  assert.deepEqual(titles(), ["一つ目", "二つ目"]);
  assert.equal(getTask(a.id)!.updatedAt, before.updatedAt);
  assert.equal(getTaskActivity(a.id).length, logs);
  assert.throws(() => skipCand(a.id, true, "ai:claude-code:app-dev", NOON), ValidationError);
  assert.equal(skipCand("no-such-task", true, "human", NOON), false);
});

test("⚑ 今日やる: 旗が付き、番号の付いた物だけの日は、続きの番号も付く", () => {
  const [a, b, c] = ["一つ目", "二つ目", "三つ目"].map((t) => due(t));
  assert.equal(pickToday(a.id, "human", NOON)!.todayNo, 1);
  assert.equal(pickToday(b.id, "human", NOON)!.todayNo, 2);
  assert.equal(pickToday(b.id, "human", NOON)!.todayNo, 2, "もう1度押しても、番号は外れない");
  assert.equal(total(), 1);
  // 番号の無い物が先にある日は、番号を付けない(付けると、先に決めた物より上に出る)
  const loose = mk("番号の無い物");
  setToday(loose.id, true, "human", NOON);
  assert.equal(pickToday(c.id, "human", NOON)!.todayNo, null);
  assert.equal(getTask(c.id)!.todayOn, DAY);
  assert.throws(() => pickToday(a.id, "ai:claude-code:app-dev", NOON), ValidationError);
  assert.equal(pickToday("no-such-task", "human", NOON), null);
});

test("済んだ物と毎日の物は、番号を付けるかの見分けに入れない", () => {
  const done = mk("済んだ物");
  setToday(done.id, true, "human", NOON);
  updateTask(done.id, { status: "done" }, "human");
  const auto = mk("毎朝の体操");
  setToday(auto.id, true, "human", NOON);
  getDb().run(sql`UPDATE tasks SET today_by = 'auto' WHERE id = ${auto.id}`);
  assert.equal(pickToday(due("一つ目").id, "human", NOON)!.todayNo, 1);
});

test("前に決めて残った物を、入れてから外すと、残った物に戻る", () => {
  const t = flagged("本棚を直す", "2026-12-18");
  pickToday(t.id, "human", NOON);
  assert.equal(total(), 0);
  setToday(t.id, false, "human", NOON);
  const row = getTask(t.id)!;
  assert.deepEqual([row.todayOn, row.todayBy, row.todayPrev], ["2026-12-18", "human", null]);
  assert.deepEqual(todayCands(NOON)!.items.map((c) => c.why), ["12/18 に決めて、残っています"]);
  // もう1度外しても、前の日の旗は消えない所まで戻らない(今日の旗だけを外す)
  setToday(t.id, false, "human", NOON);
  assert.equal(getTask(t.id)!.todayOn, null, "前の日の旗を外すと、残った物からも消える");
  // 前の日の旗の無い物は、外すとふつうに空になる
  const plain = mk("はじめて決めた物");
  setToday(plain.id, true, "human", NOON);
  setToday(plain.id, false, "human", NOON);
  assert.equal(getTask(plain.id)!.todayOn, null);
});

test("自動で付いた前の日の旗には、戻さない", () => {
  const t = flagged("毎朝の体操", "2026-12-19");
  getDb().run(sql`UPDATE tasks SET today_by = 'auto' WHERE id = ${t.id}`);
  setToday(t.id, true, "human", NOON);
  setToday(t.id, false, "human", NOON);
  assert.equal(getTask(t.id)!.todayOn, null);
});

// ---- 口と画面 ----

test("REST: 候補を返し、押した事を受ける。AI と、id の無い物は断る", async () => {
  const t = due("回覧板を回す", "2020-01-01");
  mock.timers.enable({ apis: ["Date"], now: NOON });
  const get = async () => ((await (await todayGet(req())).json()) as { cands: { items: { id: string }[]; total: number } | null }).cands;
  assert.deepEqual((await get())!.items.map((c) => c.id), [t.id]);
  assert.equal((await todayPost(req({ skip: { id: t.id } }))).status, 200);
  assert.equal((await get())!.total, 0);
  assert.equal((await todayPost(req({ skip: { id: t.id, on: false } }))).status, 200);
  assert.equal((await get())!.total, 1);
  const picked = (await (await todayPost(req({ pick: { id: t.id } }))).json()) as { task: { todayOn: string } };
  assert.equal(picked.task.todayOn, DAY);
  assert.equal((await get())!.total, 0);
  assert.equal((await todayPost(req({ pick: { id: "no-such-task" } }))).status, 404);
  assert.equal((await todayPost(req({ skip: { id: "no-such-task" } }))).status, 404);
  mock.timers.setTime(jst(21).getTime());
  assert.equal(await get(), null);
});

test("待ちの行に、待っている日数を出す。待ちでない物と、今日待ち始めた物には出さない", async () => {
  const t = mk("返事を待つ", { waitingFor: "幹事の返事" }, jst(9, "2026-12-01"));
  const fresh = mk("今日から待つ", { waitingFor: "店" }, jst(9));
  const plain = mk("待ちでない物");
  const list = withWaitDays([t, fresh, plain], NOON);
  assert.deepEqual(list.map((x) => x.waitDays), [19, undefined, undefined]);
  const line = (x: Task & { waitDays?: number }) => renderToStaticMarkup(React.createElement(WaitingLine, { task: x as unknown as ApiTask }));
  assert.match(line(list[0]), /19日.*幹事の返事/);
  assert.doesNotMatch(line(list[1]), /日<\/b>/);
  const res = (await (await tasksGet(new NextRequest("http://127.0.0.1/api/tasks?status=waiting_ext"))).json()) as { tasks: { id: string; waitDays?: number }[] };
  assert.ok((res.tasks.find((x) => x.id === t.id)?.waitDays ?? 0) > 0, "一覧の口が日数を添える");
});

test("案のボタンが「⚑ 今日やる」と同じ事しかしない時は、開いた中に並べない", () => {
  assert.equal(stallSameAsFlag({ waits: null, plan: null, aiPart: null }), true);
  assert.equal(stallSameAsFlag({ waits: null, plan: "go", aiPart: null }), true);
  assert.equal(stallSameAsFlag({ waits: null, plan: "go", aiPart: "下調べをする" }), false);
  assert.equal(stallSameAsFlag({ waits: null, plan: "split", aiPart: null }), false);
  assert.equal(stallSameAsFlag({ waits: "report", plan: "go", aiPart: null }), false, "開いて答える物は、開くボタンを残す");
});

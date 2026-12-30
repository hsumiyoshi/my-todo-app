/**
 * #1860: 題名と日付だけの、短い一覧。今日の一覧は急ぐ順の4つに分けて件数を付け、返事待ちの一覧も短く返す。
 * 今までの list_tasks の形は変えない。Claude アプリの AI に添える決まりは、続けて呼ぶ間は短くする。題名は作り物
 */
import "./setup";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { POST as mcp } from "../app/api/mcp/route";
import { briefReplies, briefRow, briefToday } from "../lib/briefList";
import { getDb } from "../lib/db";
import { APP_HINT, APP_HINT_SHORT } from "../lib/live/app";
import { hintFor } from "../lib/live/hint";
import { liveStart } from "../lib/live/list";
import { noteStart } from "../lib/live/talks";
import { askQuestion } from "../lib/questions";
import { claimTask, completeTask, createTask, getTask, listTasks, type Task, updateTask } from "../lib/tasks";
import { setToday, toggleTodayNo } from "../lib/todayMark";
import { setVoiceMark } from "../lib/voiceMark";
import { waitOn, yourTurn, yourTurnCounts } from "../lib/waitOn";

const NOW = new Date(2031, 1, 3, 10, 0, 0);
const AI = "ai:claude-code:haruki" as const;
const TOKEN = "t".repeat(40);

beforeEach(() => {
  for (const t of ["questions", "task_deps", "activity_log", "tasks"]) getDb().run(sql.raw(`DELETE FROM ${t}`));
  getDb().run(sql`DELETE FROM meta WHERE key LIKE 'live.%'`);
});

const mine = (title: string, extra: Record<string, unknown> = {}): Task => createTask({ title, status: "todo", ...extra }, "human");
const theirs = (title: string, extra: Record<string, unknown> = {}): Task => {
  const t = mine(title, { assigneeType: "ai", assigneeId: "claude-code:haruki", ...extra });
  claimTask(t.id, AI);
  updateTask(t.id, { status: "doing" }, AI);
  return getTask(t.id)!;
};
const report = (t: Task) => completeTask(t.id, "**何の話か**: 棚の件です。\n\n**あなたの分**: ありません", AI, { purpose: "本を片付けるため" });
const wait = () => new Promise((r) => setTimeout(r, 3));

type Reply = { content: { text: string }[]; isError?: boolean };
const call = async (args: object, actor = "claude-code:haruki"): Promise<Reply> => {
  process.env.API_TOKEN = TOKEN;
  try {
    const res = await mcp(
      new NextRequest("http://localhost/api/mcp", {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "x-actor-id": actor, "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_tasks", arguments: args } }),
      })
    );
    const text = await res.text();
    return JSON.parse(text.startsWith("{") ? text : /^data: (.*)$/m.exec(text)![1]).result as Reply;
  } finally {
    delete process.env.API_TOKEN;
  }
};
const list = async (args: object) => JSON.parse((await call(args)).content[0].text);

test("今日の一覧: 締切を過ぎた物が、件数付きで先頭。急ぐ順の4つに分け、同じ物は1回だけ出る", () => {
  // 後から作った物の方が、ふだんの一覧では先に並ぶ。それでも、締切の古い物が先
  const older = mine("鍵を返す", { dueDate: "2031-01-20", status: "inbox" });
  const late = mine("本を返す", { dueDate: "2031-02-01", scheduledDate: "2031-02-03" });
  const due = mine("布を切る", { dueDate: "2031-02-03", estimateMin: 30 });
  const weekly = mine("床を磨く", { scheduledDate: "2031-02-02", recur: "week" });
  const timed = mine("棚を直す", { scheduledDate: "2031-02-03", timeBlockStart: "2031-02-03T15:00", timeBlockEnd: "2031-02-03T15:30" });
  const flag = mine("花を植える");
  mine("先の物", { scheduledDate: "2031-02-04", dueDate: "2031-02-05" });
  mine("日付なし");
  // 未整理の物は、予定日だけでは出さない(ホームと同じ)
  mine("未整理", { scheduledDate: "2031-02-03", status: "inbox" });
  for (const t of [flag, timed]) setToday(t.id, true, "human", NOW);
  const gone = mine("済んだ物");
  setToday(gone.id, true, "human", NOW);
  updateTask(gone.id, { status: "done" }, "human");
  toggleTodayNo(timed.id, "human", NOW);

  const v = briefToday(NOW);
  assert.deepEqual(Object.keys(v), ["day", "counts", "overdue", "dueToday", "planned", "marked"]);
  assert.deepEqual(v, {
    day: "2031-02-03",
    counts: { all: 6, overdue: 2, dueToday: 1, planned: 2, marked: 1, done: 1 },
    overdue: [
      { seq: older.seq, title: "鍵を返す", status: "inbox", who: "human", due: "2031-01-20" },
      { seq: late.seq, title: "本を返す", status: "todo", who: "human", planned: "2031-02-03", due: "2031-02-01" },
    ],
    dueToday: [{ seq: due.seq, title: "布を切る", status: "todo", who: "human", due: "2031-02-03", min: 30 }],
    // 今日やるの順番が先。残りは、日と時刻の早い順
    planned: [
      { seq: timed.seq, title: "棚を直す", status: "todo", who: "human", planned: "2031-02-03", time: "15:00", today: true, no: 1 },
      { seq: weekly.seq, title: "床を磨く", status: "todo", who: "human", planned: "2031-02-02" },
    ],
    marked: [{ seq: flag.seq, title: "花を植える", status: "todo", who: "human", today: true }],
  });
  assert.deepEqual(briefToday(new Date(2031, 1, 4, 3, 0, 0)).day, "2031-02-03", "朝4時までは、前の日");
  // 絞り込み。無い所は返さない
  assert.deepEqual(Object.keys(briefToday(NOW, (t) => t.id === due.id)), ["day", "counts", "dueToday"]);
  assert.equal(briefToday(NOW, (t) => t.id === due.id).counts.done, 0);
});

test("1件の行: 担当・待ち・期間・毎日の印。説明と空の欄は返さない", () => {
  const plain = mine("板を測る", { description: "長い説明".repeat(50), checklist: [{ text: "手順", done: false }] });
  assert.deepEqual(briefRow(plain), { seq: plain.seq, title: "板を測る", status: "todo", who: "human" });
  assert.equal(briefRow(createTask({ title: "だれでも", status: "todo", assigneeType: "ai" }, "human")).who, "ai");
  const asked = theirs("色を決める");
  askQuestion(asked.id, "何色ですか", ["白", "黒"], AI);
  assert.deepEqual([briefRow(getTask(asked.id)!).who, briefRow(getTask(asked.id)!).waits], ["claude-code:haruki", "質問"]);
  const done = theirs("棚を選ぶ");
  assert.equal(briefRow(done).waits, undefined);
  report(done);
  assert.equal(briefRow(getTask(done.id)!).waits, "報告");
  const stuck = mine("返事を待つ", { waitingFor: "お店" });
  assert.equal(briefRow(stuck).status, "waiting_ext");
  setToday(plain.id, true, "human", NOW);
  assert.deepEqual([briefRow(getTask(plain.id)!, "2031-02-03").today, briefRow(getTask(plain.id)!, "2031-02-04").today], [true, undefined], "印は、その日だけ");
  getDb().run(sql`UPDATE tasks SET today_by = 'auto', today_auto = 1, span = 1 WHERE id = ${plain.id}`);
  const row = briefRow(getTask(plain.id)!, "2031-02-03");
  assert.deepEqual([row.daily, row.span], [true, true]);
});

test("返事待ちの一覧: 画面の「あなたの番」と同じ物が、届いた古い順に出る。待っている物は出さない", async () => {
  const r1 = theirs("棚を選ぶ", { dueDate: "2031-02-05" });
  report(r1);
  await wait();
  const q = theirs("色を決める");
  askQuestion(q.id, "何色ですか", ["白", "黒"], AI);
  await wait();
  const r2 = theirs("板を選ぶ");
  report(r2);
  await wait();
  const parked = theirs("布を選ぶ");
  report(parked);
  waitOn(parked.id, { title: "寸法を測る" }, "human");
  setVoiceMark(r2.id, true, "human");
  setToday(q.id, true, "human");
  const v = briefReplies();
  assert.deepEqual(v.counts, { all: 3, questions: 1, reports: 2 });
  assert.deepEqual(v.questions.map(({ seq, title, who, today }) => [seq, title, who, today]), [[q.seq, "色を決める", "claude-code:haruki", true]]);
  assert.deepEqual(v.reports.map((r) => [r.title, r.due, r.voice]), [["棚を選ぶ", "2031-02-05", undefined], ["板を選ぶ", undefined, true]]);
  assert.match(v.reports[0].came, /^\d{4}-\d{2}-\d{2}$/);
  const turn = yourTurnCounts(Date.now(), { night: true });
  assert.deepEqual([turn.review, turn.questions, turn.waiting], [2, 1, 1]);
  assert.deepEqual(new Set(yourTurn().review), new Set([r1.id, r2.id]));
  assert.deepEqual(briefReplies(new Date(), (t) => t.id === q.id).counts, { all: 1, questions: 1, reports: 0 });
});

test("list_tasks: brief と replies は短い形。付けなければ、今までの形のまま", async () => {
  const day = briefToday().day;
  const a = mine("本を返す", { dueDate: "2020-01-01", project: "house", description: "説明" });
  mine("布を切る", { scheduledDate: day });
  const r = theirs("棚を選ぶ");
  report(r);
  // 今までの形: 説明も空の欄も付き、字下げもそのまま
  const full = await call({ view: "today" });
  assert.deepEqual(JSON.parse(full.content[0].text).tasks.map((t: Task) => t.id), listTasks({ view: "today" }).map((t) => t.id));
  assert.match(full.content[0].text, /^\{\n {2}"tasks": \[\n/);
  assert.match(full.content[0].text, /"description": "説明"/);
  const today = await list({ view: "today", brief: true });
  assert.deepEqual([today.counts.all, today.counts.overdue, today.overdue[0].title], [2, 1, "本を返す"]);
  assert.deepEqual((await list({ view: "today", brief: true, project: "house" })).counts, { all: 1, overdue: 1, dueToday: 0, planned: 0, marked: 0, done: 0 });
  assert.equal((await list({ view: "today", brief: true, q: "無い言葉" })).counts.all, 0);
  assert.deepEqual(await list({ brief: true, q: "本" }), { count: 1, tasks: [{ seq: a.seq, title: "本を返す", status: "todo", who: "human", due: "2020-01-01" }] });
  assert.equal((await list({ view: "horizon", brief: true, assignee_type: "human" })).count, 2);
  const waiting = await call({ view: "replies" });
  assert.doesNotMatch(waiting.content[0].text, /\n/);
  assert.deepEqual(JSON.parse(waiting.content[0].text).counts, { all: 1, questions: 0, reports: 1 });
  assert.equal((await list({ view: "replies", assignee_type: "human" })).counts.all, 0);
});

test("声の会話の始まり: 今日の一覧に、過ぎた予定・毎週の物・毎日の物が、行で出る。AI の担当は、今日やるの印のある物だけ", () => {
  const weekly = mine("【家の計画】床を磨く", { scheduledDate: "2031-02-02", recur: "week" });
  const daily = mine("水をやる", { scheduledDate: "2031-02-03" });
  setToday(daily.id, true, "human", NOW);
  getDb().run(sql`UPDATE tasks SET today_by = 'auto', today_auto = 1 WHERE id = ${daily.id}`);
  const ai = theirs("見積もりを比べる", { scheduledDate: "2031-02-03" });
  assert.deepEqual(liveStart(NOW).today, {
    counts: { all: 2, overdue: 0, dueToday: 0, planned: 2, marked: 0, done: 0 },
    planned: [
      { seq: daily.seq, say: "水をやる", daily: true },
      { seq: weekly.seq, say: "床を磨く", planned: "2月2日(過ぎた)" },
    ],
  });
  setToday(ai.id, true, "human", NOW);
  assert.equal(liveStart(NOW).today.counts.planned, 3);
});

test("決まりの文: 1回目は全文。続けて呼ぶ間は短い形。間が空いた時・1時間ごと・別の AI の時は、また全文", () => {
  const at = (min: number) => new Date(NOW.getTime() + min * 60_000);
  assert.equal(hintFor("ai:claude-code:app-dev", NOW), null, "作業のセッションには添えない");
  assert.equal(hintFor("ai:ClaudeTalk", NOW), APP_HINT);
  assert.equal(hintFor("ai:ClaudeTalk", at(1)), APP_HINT_SHORT);
  assert.equal(hintFor("ai:ClaudeOther", at(2)), APP_HINT);
  assert.equal(hintFor("ai:ClaudeTalk", at(3)), APP_HINT);
  for (let m = 12; m <= 63; m += 9) assert.equal(hintFor("ai:ClaudeTalk", at(m)), APP_HINT_SHORT, `${m}分`);
  assert.equal(hintFor("ai:ClaudeTalk", at(66)), APP_HINT, "続けて呼んでいても、1時間で全文に戻る");
  assert.equal(hintFor("ai:ClaudeTalk", at(77)), APP_HINT, "10分より空いたら、別の会話かもしれない");
  // live_start で決まりを渡した後は、間が空いても短い形
  noteStart("ai:ClaudeTalk", at(100));
  assert.equal(hintFor("ai:ClaudeTalk", at(130)), APP_HINT_SHORT);
  assert.equal(hintFor("ai:ClaudeOther", at(130)), APP_HINT);
  assert.equal(hintFor("ai:ClaudeTalk", at(161)), APP_HINT);
  assert.ok(APP_HINT_SHORT.length * 4 < APP_HINT.length, `${APP_HINT_SHORT.length} / ${APP_HINT.length}`);
  assert.match(APP_HINT_SHORT, /live_start/);
});

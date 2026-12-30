/**
 * 前の晩に選んだ物と、寝る前に届いた物を、次の朝も今日やるに入れる(#1834)。
 * - 次の日にやる物を選ぶ質問(next_day)で、人間が選んだ選択肢の #番号 のタスクに、朝4時の後に旗を立てる
 * - 寝る前(20時の後)に届いた毎日の物は、旗が付いたままなら、次の朝も残す
 */
import "./setup";
import { afterEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { POST as askPost } from "../app/api/questions/route";
import { POST as mcpPost } from "../app/api/mcp/route";
import { raiseDailyMarks } from "../lib/dailyMark";
import { isAutoMark } from "../lib/dailyMarkRules";
import { getDb } from "../lib/db";
import { raiseNextDay } from "../lib/nextDay";
import { chosenSeq, optionSeq } from "../lib/nextDayRules";
import { answerQuestion, askQuestion } from "../lib/questions";
import { runReminderJob } from "../lib/reminderJob";
import { completeTask, createTask, getTask, updateTask, type TaskInput } from "../lib/tasks";
import { setToday } from "../lib/todayMark";

const AI = "ai:claude-code:news";
const EVE = "2031-05-05";
const DAY = "2031-05-06";
const at = (s: string) => new Date(s);
const clear = () => {
  getDb().run(sql`DELETE FROM questions`);
  getDb().run(sql`DELETE FROM tasks`);
};
/** その時刻に動かす */
function when<T>(time: string, fn: () => T): T {
  mock.timers.enable({ apis: ["Date"], now: at(time) });
  try {
    return fn();
  } finally {
    mock.timers.reset();
  }
}
const made = (time: string, title: string, extra: Partial<TaskInput> = {}, actor = AI) => when(time, () => createTask({ title, status: "todo", ...extra }, actor));
const mark = (id: string) => getTask(id)!.todayOn;
/** 夜の紙と、明日の一手を選ぶ質問 */
function ask(time: string, options: string[], extra: { nextDay?: unknown } = { nextDay: true }) {
  const sheet = made(time, "夜の紙");
  return when(time, () => askQuestion(sheet.id, "明日の一手を、1つだけ選んでください", options, AI, { purpose: "明日の始まりを軽くするため", ...extra }));
}
afterEach(() => mock.timers.reset());

test("選択肢の読み方: 最初の #番号 を読む。選んだ後に書き足した文と、自由に書いた答えの番号は読まない", () => {
  assert.equal(optionSeq("見出しを1つ選ぶ(#12・5分)"), 12);
  assert.equal(optionSeq("見出しを1つ選ぶ（＃１２・5分）"), 12, "全角でも読む");
  assert.equal(optionSeq("#12 の続きで #34"), 12);
  assert.equal(optionSeq("明日は休む"), null);
  assert.equal(optionSeq("#123456789"), null);
  const opts = ["見出しを選ぶ(#12・5分)", " 色を決める(#34・10分) ", "明日は休む"];
  assert.equal(chosenSeq("見出しを選ぶ(#12・5分)", opts), 12);
  assert.equal(chosenSeq("色を決める(#34・10分)\n#12 は後で", opts), 34);
  assert.equal(chosenSeq("明日は休む\n#12 はやらない", opts), null);
  assert.equal(chosenSeq("#12 をやる", opts), null);
  assert.equal(chosenSeq("", opts), null);
});

test("前の晩に選んだタスクに、朝4時の後に旗が立つ。人間が選んだ物として入り、外したら戻らない", () => {
  clear();
  const a = made(`${EVE}T10:00:00`, "見出しを選ぶ", {}, "human");
  const b = made(`${EVE}T10:00:00`, "色を決める", {}, "human");
  const q = ask(`${EVE}T23:00:00`, [`見出しを選ぶ(#${a.seq}・5分)`, `色を決める(#${b.seq}・10分)`, "明日は休む"]);
  assert.equal(q.nextDay, true);
  when(`${EVE}T23:20:00`, () => answerQuestion(q.id, `見出しを選ぶ(#${a.seq}・5分)`, "human"));
  assert.equal(mark(a.id), null, "その晩には立てない");
  assert.deepEqual(raiseNextDay(at(`${EVE}T23:24:00`)), []);
  assert.deepEqual(raiseNextDay(at(`${DAY}T03:24:00`)), [], "0時〜4時は立てない");
  assert.deepEqual(raiseNextDay(at(`${DAY}T04:24:00`)), [a.id]);
  const t = getTask(a.id)!;
  assert.deepEqual([t.todayOn, t.todayBy, t.todayAuto, t.todayNo, isAutoMark(t)], [DAY, "human", DAY, null, false]);
  assert.equal(mark(b.id), null);
  assert.deepEqual(raiseNextDay(at(`${DAY}T05:24:00`)), []);
  setToday(a.id, false, "human", at(`${DAY}T08:00:00`));
  assert.deepEqual(raiseNextDay(at(`${DAY}T08:24:00`)), []);
  assert.equal(mark(a.id), null);
  assert.deepEqual(raiseNextDay(at("2031-05-07T04:24:00")), [], "その次の日には立てない");
});

test("0時を過ぎて出した質問は、その朝の分。朝になってから答えたら、その場で立つ", () => {
  clear();
  const a = made(`${EVE}T10:00:00`, "見出しを選ぶ", {}, "human");
  const q = ask(`${DAY}T00:30:00`, [`見出しを選ぶ(#${a.seq})`]);
  when(`${DAY}T00:40:00`, () => answerQuestion(q.id, `見出しを選ぶ(#${a.seq})`, "human"));
  assert.equal(mark(a.id), null);
  assert.deepEqual(raiseNextDay(at(`${DAY}T04:24:00`)), [a.id]);
  clear();
  // 自分のタスクを選ぶ質問。答えの返り値にも、旗が出る
  const own = made(`${EVE}T10:00:00`, "色を決める");
  const own2 = when(`${EVE}T23:00:00`, () => askQuestion(own.id, "明日の一手を選んでください", [`色を決める(#${own.seq})`], AI, { nextDay: true }));
  const res = when(`${DAY}T08:10:00`, () => answerQuestion(own2.id, `色を決める(#${own.seq})\n朝のうちに`, "human"));
  assert.equal(res.task!.todayOn, DAY);
  assert.equal(mark(own.id), DAY);
  clear();
  // 次の日の夜に答えた物は、もう過ぎた日の分
  const late = made(`${EVE}T10:00:00`, "箱を選ぶ", {}, "human");
  const q3 = ask(`${EVE}T23:00:00`, [`箱を選ぶ(#${late.seq})`]);
  when("2031-05-07T09:00:00", () => answerQuestion(q3.id, `箱を選ぶ(#${late.seq})`, "human"));
  assert.equal(mark(late.id), null);
  // 選んだ日の夜中(0時〜4時)に答えた物も、すぐ4時に外れるので立てない
  const q4 = ask("2031-05-04T23:00:00", [`箱を選ぶ(#${late.seq})`]);
  when(`${DAY}T01:00:00`, () => answerQuestion(q4.id, `箱を選ぶ(#${late.seq})`, "human"));
  assert.equal(mark(late.id), null);
});

test("立てない物: 印の無い質問・休む・秘書の答え・済んだタスク・無い番号。待っている物と AI の担当には立てる", () => {
  clear();
  const t = made(`${EVE}T10:00:00`, "見出しを選ぶ", {}, "human");
  const pick = `見出しを選ぶ(#${t.seq})`;
  const morning = () => raiseNextDay(at(`${DAY}T04:24:00`));
  const night = (options: string[], answer: string, extra?: { nextDay?: unknown }) => {
    const q = ask(`${EVE}T22:00:00`, options, extra);
    when(`${EVE}T22:10:00`, () => answerQuestion(q.id, answer, "human"));
    return q;
  };
  night([pick, "明日は休む"], pick, {});
  night([pick, "明日は休む"], "明日は休む");
  night([pick, "#9999999 を見る"], "#9999999 を見る");
  assert.deepEqual(morning(), []);
  const q = night([pick], pick);
  getDb().run(sql`UPDATE questions SET answered_by = 'clone' WHERE id = ${q.id}`);
  assert.deepEqual(morning(), [], "秘書が選んだ答えでは立てない");
  getDb().run(sql`UPDATE questions SET answered_by = 'human' WHERE id = ${q.id}`);
  updateTask(t.id, { status: "done" }, "human");
  assert.deepEqual(morning(), []);
  // 報告が届いて、人間が選ぶのを待っている物も、人間が選んだので立てる
  const r = made(`${EVE}T10:00:00`, "色を決める", { assigneeType: "ai" });
  completeTask(r.id, "色の案を出した", AI);
  night([`色を決める(#${r.seq})`], `色を決める(#${r.seq})`);
  assert.deepEqual(morning(), [r.id]);
});

test("毎日の物を選んだ時は、人間が選んだ物になる。先に人間が付けた旗と番号は動かさない", async () => {
  clear();
  const d = made(`${EVE}T10:00:00`, "体操", { recur: "day" }, "human");
  const q = ask(`${EVE}T22:00:00`, [`体操(#${d.seq})`]);
  when(`${EVE}T22:10:00`, () => answerQuestion(q.id, `体操(#${d.seq})`, "human"));
  mock.timers.enable({ apis: ["Date"], now: at(`${DAY}T04:24:00`) });
  await runReminderJob();
  mock.timers.reset();
  assert.deepEqual([mark(d.id), getTask(d.id)!.todayBy], [DAY, "human"]);
  getDb().run(sql`UPDATE tasks SET today_auto = NULL, today_no = 1 WHERE id = ${d.id}`);
  raiseNextDay(at(`${DAY}T09:24:00`));
  assert.equal(getTask(d.id)!.todayNo, 1);
});

test("質問の口: 番号の無い選択肢だけの物と、真偽でない値を断る。API と MCP の両方で受ける", async () => {
  clear();
  assert.throws(() => ask(`${EVE}T22:00:00`, ["休む", "続ける"]), /「#123」の形/);
  assert.throws(() => ask(`${EVE}T22:00:00`, ["#1 を見る"], { nextDay: "true" }), /next_day は true か false/);
  assert.equal(ask(`${EVE}T22:00:00`, ["休む"], { nextDay: false }).nextDay, false);
  const t = createTask({ title: "夜の紙", status: "todo" }, AI);
  const u = createTask({ title: "夜の紙2", status: "todo" }, AI);
  process.env.API_TOKEN = "t1834";
  const headers = { authorization: "Bearer t1834", "x-actor-id": "claude-code:news", "content-type": "application/json", accept: "application/json, text/event-stream" };
  try {
    const res = await askPost(new NextRequest("http://x/api/questions", { method: "POST", headers, body: JSON.stringify({ taskId: t.id, text: "どれにしますか", options: ["#1 を見る"], next_day: true }) }));
    assert.equal((await res.json()).question.nextDay, true);
    const args = { task_id: u.id, question: "どれにしますか", options: ["#1 を見る"], next_day: true, purpose: "明日の始まりを軽くするため" };
    const mcp = await mcpPost(new NextRequest("http://x/api/mcp", { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ask_human", arguments: args } }) }));
    assert.match(await mcp.text(), /nextDay\\": true/);
  } finally {
    delete process.env.API_TOKEN;
  }
});

test("寝る前に届いた毎日の物は、次の朝も今日やるに残る。昼の物・外した物・済んだ物・今日の分が届いた後は残さない", () => {
  const night = (hour: string) => {
    clear();
    made(`2031-05-04T${hour}`, "夜の紙 5/4");
    return made(`${EVE}T${hour}`, "夜の紙 5/5");
  };
  const morning = () => [...raiseDailyMarks(at(`${DAY}T04:24:00`)).keys()];
  let s = night("23:00:00");
  assert.equal(mark(s.id), EVE);
  assert.deepEqual(morning(), [s.id]);
  assert.deepEqual([mark(s.id), isAutoMark(getTask(s.id)!)], [DAY, true]);
  assert.deepEqual([...raiseDailyMarks(at("2031-05-07T04:24:00")).keys()], [], "次の朝の1回だけ");
  assert.deepEqual([night("20:00:00").id], morning());
  night("19:59:00");
  assert.deepEqual(morning(), [], "昼に届いた物は、その日だけ");
  s = night("23:00:00");
  setToday(s.id, false, "human", at(`${EVE}T23:30:00`));
  assert.deepEqual(morning(), [], "前の晩に外した物");
  s = night("23:00:00");
  updateTask(s.id, { status: "done" }, "human");
  assert.deepEqual(morning(), []);
  night("23:00:00");
  const today = made(`${DAY}T01:00:00`, "夜の紙 5/6");
  assert.deepEqual(morning(), [today.id]);
  // 続きでない物(初めて届いた物・3日空いた物)は、夜に届いても立てない
  clear();
  made("2031-05-02T23:00:00", "夜の紙 5/2");
  const alone = made(`${EVE}T23:00:00`, "夜の紙 5/5");
  getDb().run(sql`UPDATE tasks SET today_on = ${EVE} WHERE id = ${alone.id}`);
  assert.deepEqual(morning(), []);
});

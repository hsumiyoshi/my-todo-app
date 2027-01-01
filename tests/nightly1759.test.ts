/**
 * 今夜の順番の最後に置く、夜に届く毎日の物(#1759 への追加の頼み)。
 * 名前は決め打ちせず、前の回が20時より後に届いた、AI が毎日作る物を拾う。題名は作り物
 */
import "./setup";
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { createTask, updateTask, type Task } from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { nightlyLast } from "../lib/evening/nightly";
import { eveningView, saveOrder } from "../lib/evening/order";
import { eveningRemains } from "../lib/evening/rules";

const BIZ = "ai:claude-code:haruki";
const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m);
const NIGHT = at(20, 22);
beforeEach(() => {
  for (const t of ["evening_items", "evening_orders", "questions", "activity_log", "tasks"]) getDb().run(sql.raw(`DELETE FROM ${t}`));
});
/** AI が作って人間に渡した物 */
function sheet(title: string, when: Date, extra: Record<string, unknown> = {}, actor: "human" | typeof BIZ = BIZ): Task {
  const t = createTask({ title, status: "todo", assigneeType: "human", steps: ["読む"], ...extra }, actor);
  getDb().run(sql`UPDATE tasks SET created_at = ${when.toISOString()}, updated_at = ${when.toISOString()}, today_on = NULL, today_by = NULL WHERE id = ${t.id}`);
  return t;
}
const names = (now = NIGHT) => nightlyLast(now).map((l) => l.name);

test("前の回が20時より後に届いた、AI が毎日作る物を拾う。届く前も、場所と前の時刻を出す", () => {
  sheet("夜の便り 2026-12-19", at(19, 23, 4));
  assert.deepEqual(nightlyLast(NIGHT), [{ name: "夜の便り", task: null, before: { yesterday: true, time: "23:04" }, ask: false, read: false }]);
  assert.deepEqual(names(at(21, 21)), ["夜の便り"], "1日抜けても続きと見る");
  assert.equal(nightlyLast(at(21, 21))[0].before.yesterday, false, "おとといの物を「きのう」と書かない");
  assert.deepEqual(names(at(22, 21)), [], "2日抜けたら、もう毎晩の物ではない");
});

test("朝に届く物・人間が作った物・AI の担当の物・日付の無い物は拾わない", () => {
  sheet("朝の便り 12/19", at(19, 7, 15));
  sheet("夕方の便り 12/19", at(19, 19, 59));
  sheet("自分の日記 12/19", at(19, 22), {}, "human");
  sheet("AI の点検 12/19", at(19, 22), { assigneeType: "ai", assigneeId: "claude-code:haruki" });
  sheet("箱を片付ける", at(19, 22));
  assert.deepEqual(names(), []);
  sheet("ちょうどの便り 12/19", at(19, 20));
  assert.deepEqual(names(), ["ちょうどの便り"], "20時ちょうどからは、夜の物");
});

test("今夜だけの物は、毎晩の物と見ない", () => {
  sheet("夜の便り 12/20", at(20, 21));
  assert.deepEqual(names(), []);
});

test("届いたら、今夜の分を開ける。選ぶ物に答えると、読んだ物になる", () => {
  sheet("夜の便り 12/19", at(19, 23, 4));
  const t = sheet("夜の便り 12/20", at(20, 21, 20));
  let [l] = nightlyLast(NIGHT);
  assert.deepEqual([l.task?.taskId, l.ask, l.read, l.before.time], [t.id, false, false, "23:04"]);
  const q = askQuestion(t.id, "明日の一手は、どれにしますか", ["本を読む", "明日は休む"], BIZ);
  [l] = nightlyLast(NIGHT);
  assert.deepEqual([l.ask, l.read], [true, false]);
  answerQuestion(q.id, "明日は休む", "human");
  [l] = nightlyLast(NIGHT);
  assert.deepEqual([l.ask, l.read], [false, true], "答えた後は、開いて残っていても読んだ物");
});

test("選ぶ物が無い時は、済ませるか片付けると、読んだ物になる", () => {
  sheet("夜の便り 12/19", at(19, 23, 4));
  const t = sheet("夜の便り 12/20", at(20, 21, 20));
  updateTask(t.id, { status: "done" }, "human");
  assert.equal(nightlyLast(NIGHT)[0].read, true);
  updateTask(t.id, { status: "todo" }, "human");
  assert.equal(nightlyLast(NIGHT)[0].read, false);
  updateTask(t.id, { status: "archived" }, "human");
  assert.equal(nightlyLast(NIGHT)[0].read, true);
});

test("最後の場所にだけ出し、順番と、AI への返事の欄には重ねない", () => {
  sheet("夜の便り 12/19", at(19, 23, 4));
  getDb().run(sql`UPDATE tasks SET status = 'done'`);
  const work = sheet("棚を組み立てる", at(20, 9), { dueDate: "2026-12-20" }, "human");
  const t = sheet("夜の便り 12/20", at(20, 21, 20), { dueDate: "2026-12-20" });
  saveOrder([work, t].map((x) => ({ taskId: x.id, kind: "hands" as const, minutes: 30 })), { runId: 1, note: null }, at(20, 17));
  let v = eveningView(NIGHT)!;
  assert.deepEqual([v.items.map((i) => i.taskId), v.last.map((l) => l.task?.taskId)], [[work.id], [t.id]], "順番に入っていても、最後の場所にだけ出す");
  askQuestion(t.id, "どれにしますか", ["読む", "休む"], BIZ);
  v = eveningView(NIGHT)!;
  assert.deepEqual([v.replies.length, v.last[0].ask], [0, true]);
  assert.equal(eveningRemains(v, NIGHT.getTime()), true);
});

test("読む物が残っていても、順番が済めば、AI の画面の上の1行は消える", () => {
  sheet("夜の便り 12/19", at(19, 23, 4));
  getDb().run(sql`UPDATE tasks SET status = 'done'`);
  sheet("夜の便り 12/20", at(20, 21, 20));
  saveOrder([], { runId: 1, note: null }, at(20, 17));
  const v = eveningView(NIGHT)!;
  assert.deepEqual([v.items.length, v.last.length, eveningRemains(v, NIGHT.getTime())], [0, 1, false]);
});

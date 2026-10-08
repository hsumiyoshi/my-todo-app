/**
 * 24回目のテスト。
 * - 他者待ちはステータスをやめ「Todo + 待ち相手」で持つ(lib/place.ts)。判定は今までの他者待ちと同じにする
 * - 時間枠の日付と予定日(やる日)をそろえる(片方だけ動いて、移した先の日のタイムラインから消えた)
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { claimTask, createTask, getTask, listTasks, revertStatus, updateTask, ValidationError } from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { sessionView } from "../lib/aiView";
import { isWaitingOn, placeOf } from "../lib/place";

const AI1 = "ai:claude-code:alpha";
const throwsWith = (fn: () => unknown, re: RegExp) =>
  assert.throws(fn, (e: unknown) => e instanceof ValidationError && re.test(e.message));

test("他者待ち: waiting_ext で起票・更新すると Todo + 待ち相手で保存する", () => {
  const t = createTask({ title: "見積もり待ち", status: "waiting_ext", waitingFor: "田中さん" }, "human");
  assert.equal(t.status, "todo");
  assert.equal(t.waitingFor, "田中さん");
  assert.equal(placeOf(t), "waiting_ext");
  const u = createTask({ title: "あとで待ちにする", status: "todo" }, "human");
  const w = updateTask(u.id, { status: "waiting_ext", waitingFor: "銀行" }, "human")!;
  assert.equal(w.status, "todo");
  assert.ok(isWaitingOn(w));
  // 相手の無い他者待ちは作らない
  throwsWith(() => createTask({ title: "相手なし", status: "waiting_ext" }, "human"), /waitingFor/);
  throwsWith(() => updateTask(u.id, { status: "waiting_ext", waitingFor: "" }, "human"), /waitingFor/);
});

test("他者待ち: Todo を送り直すと待ちを解く。ほかの欄を変えても待ちのまま", () => {
  const t = createTask({ title: "返事待ち", status: "waiting_ext", waitingFor: "A社" }, "human");
  assert.ok(isWaitingOn(updateTask(t.id, { description: "催促した" }, "human")!));
  const back = updateTask(t.id, { status: "todo" }, "human")!;
  assert.equal(back.waitingFor, null);
  assert.equal(placeOf(back), "todo");
});

test("他者待ち: AIは着手・claim できず、着手できる委任にも共有プールにも出さない", () => {
  const t = createTask({ title: "AIの待ち", status: "waiting_ext", waitingFor: "CI", assigneeType: "ai" }, "human");
  throwsWith(() => claimTask(t.id, AI1), /他者待ち/);
  throwsWith(() => updateTask(t.id, { status: "doing" }, AI1), /他者待ち/);
  const view = sessionView(AI1);
  assert.ok(!view.buckets.delegatedTodo.some((i) => i.id === t.id));
  // 人間のタスクを、AIが待ちにする・待ちを解くことはできない(置き場は人間が決める)
  const h = createTask({ title: "人間の Todo", status: "todo", assigneeType: "ai" }, "human");
  throwsWith(() => updateTask(h.id, { waitingFor: "誰か" }, AI1), /他者待ち/);
  throwsWith(() => updateTask(t.id, { waitingFor: "" }, AI1), /他者待ち/);
});

test("他者待ち: AIの自作は status=todo で待ちを解いてから着手できる", () => {
  const own = createTask({ title: "自作の待ち", status: "waiting_ext", waitingFor: "CI", assigneeType: "ai" }, AI1);
  const back = updateTask(own.id, { status: "todo" }, AI1)!;
  assert.equal(placeOf(back), "todo");
  assert.equal(updateTask(own.id, { status: "doing" }, AI1)?.status, "doing");
});

test("他者待ち: 一覧で waiting_ext を頼むと、待ち相手のある Todo を返す", () => {
  const w = createTask({ title: "一覧の待ち", status: "waiting_ext", waitingFor: "大家さん" }, "human");
  const plain = createTask({ title: "一覧のふつうの Todo", status: "todo" }, "human");
  const ids = listTasks({ statuses: ["waiting_ext"] }).map((t) => t.id);
  assert.ok(ids.includes(w.id));
  assert.ok(!ids.includes(plain.id));
});

test("他者待ち: 質問して答えると待ち相手ごと戻り、完了の取り消しでも相手ごと戻る", () => {
  const t = createTask({ title: "待ちの質問", status: "waiting_ext", waitingFor: "税理士" }, "human");
  const q = askQuestion(t.id, "催促しますか?", undefined, AI1);
  answerQuestion(q.id, "まだ", "human");
  assert.equal(getTask(t.id)!.waitingFor, "税理士");
  assert.ok(isWaitingOn(getTask(t.id)!));
  updateTask(t.id, { status: "done" }, "human");
  const r = revertStatus(t.id, "human")!;
  assert.ok(isWaitingOn(r));
  assert.equal(r.waitingFor, "税理士");
});

test("時間枠と予定日: 予定日を動かすと、時間枠も同じ時刻のまま移る", () => {
  const t = createTask(
    { title: "朝会", status: "todo", timeBlockStart: "2026-10-08T09:30:00", timeBlockEnd: "2026-10-08T10:00:00" },
    "human"
  );
  assert.equal(t.scheduledDate, "2026-10-08");
  const moved = updateTask(t.id, { scheduledDate: "2026-10-09" }, "human")!;
  assert.equal(moved.timeBlockStart, "2026-10-09T09:30:00");
  assert.equal(moved.timeBlockEnd, "2026-10-09T10:00:00");
  // 月をまたいでも日数で動かす
  const far = updateTask(t.id, { scheduledDate: "2026-11-02" }, "human")!;
  assert.equal(far.timeBlockStart, "2026-11-02T09:30:00");
});

test("時間枠と予定日: 時間枠を別の日へ運ぶと、予定日もその日になる。両方送れば送ったとおり", () => {
  const t = createTask({ title: "週で運ぶ", status: "todo", scheduledDate: "2026-10-09" }, "human");
  const placed = updateTask(t.id, { timeBlockStart: "2026-10-10T11:00:00", timeBlockEnd: "2026-10-10T12:00:00" }, "human")!;
  assert.equal(placed.scheduledDate, "2026-10-10");
  const both = updateTask(
    t.id,
    { scheduledDate: "2026-10-12", timeBlockStart: "2026-10-12T08:00:00", timeBlockEnd: "2026-10-12T08:30:00" },
    "human"
  )!;
  assert.equal(both.scheduledDate, "2026-10-12");
  assert.equal(both.timeBlockStart, "2026-10-12T08:00:00");
  // 時間枠を外しても予定日は残す
  const cleared = updateTask(t.id, { timeBlockStart: "", timeBlockEnd: "" }, "human")!;
  assert.equal(cleared.scheduledDate, "2026-10-12");
  assert.equal(cleared.timeBlockStart, null);
});

test("時間枠と予定日: 時間枠を置いて起票したら、予定日はその日", () => {
  const t = createTask(
    { title: "記法の時刻", status: "todo", scheduledDate: "2026-10-20", timeBlockStart: "2026-10-21T15:00:00", timeBlockEnd: "2026-10-21T15:30:00" },
    "human"
  );
  assert.equal(t.scheduledDate, "2026-10-21");
});

test("繰り返し(#153): 毎月の最終営業日は土日・祝日を除いた月の最後の日、毎月末日は月の末日", async () => {
  const { nextRecurrence } = await import("../lib/tasks");
  // 10/30(金)の次は 11/30(月)。「毎月」と違い、月によってずれない
  assert.equal(nextRecurrence("2026-10-30", "lastbizday", "2026-10-30"), "2026-11-30");
  // 2027/1/31 は日曜なので 1/29(金)。2/28 も日曜なので 2/26(金)
  assert.equal(nextRecurrence("2026-12-31", "lastbizday", "2026-12-31"), "2027-01-29");
  assert.equal(nextRecurrence("2027-01-29", "lastbizday", "2027-01-29"), "2027-02-26");
  // その月の最終営業日がまだ先なら、その月の分
  assert.equal(nextRecurrence("2026-10-05", "lastbizday", "2026-10-05"), "2026-10-30");
  // 祝日も飛ばす: 2029/4/30(月)は振替休日なので、4/27(金)
  assert.equal(nextRecurrence("2029-03-30", "lastbizday", "2029-03-30"), "2029-04-27");
  assert.equal(nextRecurrence("2027-01-31", "monthend", "2027-01-31"), "2027-02-28");
  assert.equal(nextRecurrence("2027-02-28", "monthend", "2027-02-28"), "2027-03-31");
  assert.equal(nextRecurrence("2027-02-10", "monthend", "2027-02-10"), "2027-02-28");
});

test("繰り返し(#153): 最終営業日の繰り返しは、完了すると次の月の最終営業日を締切にして次回分を作る", () => {
  const t = createTask({ title: "作業報告書のアップロード", status: "todo", recur: "lastbizday", dueDate: "2099-10-30" }, "human");
  updateTask(t.id, { status: "done" }, "human");
  const next = listTasks({ statuses: ["backlog", "todo"] }).find((x) => x.title === "作業報告書のアップロード" && x.id !== t.id);
  assert.ok(next, "次回分ができる");
  // 2099/11/30 は月曜
  assert.equal(next!.dueDate, "2099-11-30");
  assert.equal(next!.recur, "lastbizday");
  throwsWith(() => createTask({ title: "x", recur: "lastday" }, "human"), /recur/);
});

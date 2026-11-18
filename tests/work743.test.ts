/**
 * #743: 作業モード。画面を左右に分けて作業する時に、1つのタスクだけを半分の幅いっぱいに出す。
 * 手順の済みの印は端末だけに覚える。終えたら「今日の次のタスクへ」で、今日の予定の順に次を開く
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { nextStep, nextWorkTask, parseChecked, stepsKey, todayOrder, workHref, type WorkTask } from "../lib/workMode";

const DAY = "2026-11-18";
let n = 0;
const task = (extra: Partial<WorkTask> = {}): WorkTask => ({
  id: `t${++n}`,
  seq: 100 + n,
  status: "todo",
  assigneeType: "human",
  waitingFor: null,
  reportedAt: null,
  scheduledDate: null,
  dueDate: null,
  timeBlockStart: null,
  priority: null,
  span: false,
  ...extra,
});

test("済みの印: 端末に覚えた物を読む。形の違う物・範囲の外・重なりは捨てる", () => {
  assert.equal(stepsKey("abc"), "todo:work:steps:abc");
  assert.deepEqual(parseChecked("[2,0,2]", 3), [0, 2]);
  assert.deepEqual(parseChecked("[0,3,-1,1.5,\"1\"]", 3), [0]);
  assert.deepEqual(parseChecked("{}", 3), []);
  assert.deepEqual(parseChecked("こわれた", 3), []);
  assert.deepEqual(parseChecked(null, 3), []);
});

test("次にやる手順: 済みの印の無い、いちばん上の行。全部済みなら null", () => {
  assert.equal(nextStep([], 3), 0);
  assert.equal(nextStep([0], 3), 1);
  assert.equal(nextStep([1], 3), 0);
  assert.equal(nextStep([0, 1, 2], 3), null);
  assert.equal(nextStep([], 0), null);
});

test("今日の順: 時刻のある物 → 予定日の物(古い順) → 締切の物(近い順)。今日の物でない物は入れない", () => {
  const due = task({ dueDate: DAY });
  const late = task({ scheduledDate: "2026-11-16" });
  const sched = task({ scheduledDate: DAY });
  const pm = task({ timeBlockStart: `${DAY}T15:00:00` });
  const am = task({ timeBlockStart: `${DAY}T09:30:00` });
  const tomorrow = task({ scheduledDate: "2026-11-19", dueDate: "2026-11-20" });
  const otherDay = task({ timeBlockStart: "2026-11-19T09:00:00" });
  assert.deepEqual(
    todayOrder([due, late, sched, pm, am, tomorrow, otherDay], DAY).map((t) => t.id),
    [am.id, pm.id, late.id, sched.id, due.id]
  );
});

test("今日の順: 同じ段の中は、優先度 → 番号。期間の間の物は予定日の段に入れず、終わりの日は締切の段に入る", () => {
  const p2 = task({ scheduledDate: DAY, priority: 2 });
  const p0 = task({ scheduledDate: DAY, priority: 0 });
  const plain = task({ scheduledDate: DAY });
  const spanning = task({ scheduledDate: "2026-11-16", dueDate: "2026-11-25", span: true });
  const ending = task({ scheduledDate: "2026-11-10", dueDate: DAY, span: true });
  assert.deepEqual(
    todayOrder([plain, p2, p0, spanning, ending], DAY).map((t) => t.id),
    [p0.id, p2.id, plain.id, ending.id]
  );
});

test("次のタスク: 今のタスクの後ろの最初の物。済み・AIの担当・他者待ち・報告待ち・Backlog は飛ばす", () => {
  const cur = task({ timeBlockStart: `${DAY}T09:00:00`, status: "done" });
  const doneAfter = task({ timeBlockStart: `${DAY}T10:00:00`, status: "done" });
  const ai = task({ timeBlockStart: `${DAY}T11:00:00`, assigneeType: "ai" });
  const waiting = task({ timeBlockStart: `${DAY}T12:00:00`, waitingFor: "山田さん" });
  const reported = task({ timeBlockStart: `${DAY}T12:30:00`, status: "doing", reportedAt: "2026-11-18T03:00:00Z" });
  const backlog = task({ timeBlockStart: `${DAY}T12:45:00`, status: "backlog" });
  const want = task({ timeBlockStart: `${DAY}T13:00:00`, status: "doing" });
  const first = task({ scheduledDate: "2026-11-01" });
  assert.equal(nextWorkTask([first, cur, doneAfter, ai, waiting, reported, backlog, want], DAY, cur.id)?.id, want.id);
});

test("次のタスク: 今のタスクが真ん中なら、先頭でなく、すぐ後ろの物", () => {
  const a = task({ timeBlockStart: `${DAY}T09:00:00` });
  const cur = task({ timeBlockStart: `${DAY}T10:00:00`, status: "done" });
  const b = task({ timeBlockStart: `${DAY}T11:00:00` });
  assert.equal(nextWorkTask([a, cur, b], DAY, cur.id)?.id, b.id);
});

test("次のタスク: 今のタスクが最後・今日の物でない時は、今日の物の先頭。今日の物が無ければ null", () => {
  const a = task({ timeBlockStart: `${DAY}T09:00:00` });
  const b = task({ scheduledDate: DAY });
  const last = task({ dueDate: DAY });
  const someday = task({ scheduledDate: "2026-12-01" });
  assert.equal(nextWorkTask([a, b, last], DAY, last.id)?.id, a.id, "最後なら先頭へ戻る");
  assert.equal(nextWorkTask([a, b, someday], DAY, someday.id)?.id, a.id, "今日の物でない時は先頭");
  assert.equal(nextWorkTask([a, b], DAY, "unknown")?.id, a.id, "一覧に無い時も先頭");
  assert.equal(nextWorkTask([a], DAY, a.id), null, "自分しか無ければ null");
  assert.equal(nextWorkTask([someday], DAY, "x"), null);
});

test("作業モードの URL: 番号があれば番号、無ければ ID", () => {
  assert.equal(workHref({ id: "abc", seq: 12 }), "/work/12");
  assert.equal(workHref({ id: "abc", seq: null }), "/work/abc");
});

/**
 * #454 終日の欄を「予定」の行と「締切」の行に分け、札に相手の日付を添える。同じ件が2つの行(別の日)に出ても、日付で結べるように
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { ALLDAY_ROWS, datedOn, pairOf } from "../lib/datedItems";

const t = (o: { scheduledDate?: string; dueDate?: string; timeBlockStart?: string }) => ({
  scheduledDate: o.scheduledDate ?? null,
  dueDate: o.dueDate ?? null,
  timeBlockStart: o.timeBlockStart ?? null,
});
const D = "2031-08-04";

test("予定の札には締切の日を添える。同じ日なら「当日」、相手が無ければ何も添えない", () => {
  assert.deepEqual(pairOf(t({ scheduledDate: D, dueDate: "2031-08-08" }), "scheduled", D), { text: "締切 8/8", late: false });
  assert.deepEqual(pairOf(t({ scheduledDate: D, dueDate: D }), "scheduled", D), { text: "締切 当日", late: false });
  assert.equal(pairOf(t({ scheduledDate: D }), "scheduled", D), null);
});

test("締切の札には予定日を添える。予定日が無ければ時間枠の日、どちらも無ければ何も添えない", () => {
  assert.deepEqual(pairOf(t({ dueDate: D, scheduledDate: "2031-08-01" }), "due", D), { text: "予定 8/1", late: false });
  assert.deepEqual(pairOf(t({ dueDate: D, timeBlockStart: "2031-08-02T10:00:00" }), "due", D), { text: "予定 8/2", late: false });
  assert.deepEqual(
    pairOf(t({ dueDate: D, scheduledDate: "2031-08-01", timeBlockStart: "2031-08-02T10:00:00" }), "due", D),
    { text: "予定 8/1", late: false },
    "予定日と時間枠が両方あれば、予定の行に出る予定日を添える",
  );
  assert.equal(pairOf(t({ dueDate: D }), "due", D), null);
});

test("予定が締切より後なら late。予定の札・締切の札のどちらから見ても同じ", () => {
  assert.deepEqual(pairOf(t({ scheduledDate: D, dueDate: "2031-08-01" }), "scheduled", D), { text: "締切 8/1", late: true });
  assert.deepEqual(pairOf(t({ dueDate: D, scheduledDate: "2031-08-09" }), "due", D), { text: "予定 8/9", late: true });
});

test("見ている日と年が違う日付は、年を付ける", () => {
  assert.deepEqual(pairOf(t({ scheduledDate: "2031-12-30", dueDate: "2032-01-05" }), "scheduled", "2031-12-30"), {
    text: "締切 2032/1/5",
    late: false,
  });
  assert.deepEqual(pairOf(t({ dueDate: "2032-01-05", scheduledDate: "2031-12-30" }), "due", "2032-01-05"), {
    text: "予定 2031/12/30",
    late: false,
  });
});

test("行は「予定」→「締切」の順。datedOn の種類と1対1に対応する", () => {
  assert.deepEqual(
    ALLDAY_ROWS.map((r) => [r.kind, r.label]),
    [
      ["scheduled", "予定"],
      ["due", "締切"],
    ],
  );
  // 予定日と締切が別の日の件は、予定日には予定の行、締切の日には締切の行に出て、互いの日付を添える
  const task = t({ scheduledDate: "2031-08-01", dueDate: D });
  const [onPlan] = datedOn([task], "2031-08-01");
  const [onDue] = datedOn([task], D);
  assert.equal(onPlan.kind, "scheduled");
  assert.equal(onDue.kind, "due");
  assert.equal(pairOf(task, onPlan.kind, "2031-08-01")?.text, "締切 8/4");
  assert.equal(pairOf(task, onDue.kind, D)?.text, "予定 8/1");
});

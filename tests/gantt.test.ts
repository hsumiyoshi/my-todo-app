/**
 * ガント(/gantt)の帯の決め方と並べ方を固定する
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildGantt, mondayOf, type GanttInput } from "../lib/gantt";

const TODAY = "2031-03-12"; // 水曜
const FROM = "2031-03-10"; // その週の月曜

let seq = 0;
function t(p: Partial<GanttInput>): GanttInput {
  seq++;
  return {
    id: `t${seq}`,
    seq,
    title: `task ${seq}`,
    status: "todo",
    project: null,
    scheduledDate: null,
    dueDate: null,
    timeBlockStart: null,
    ...p,
  };
}
const plan = (tasks: GanttInput[], days = 28, grouping: "project" | "none" = "none") => buildGantt(tasks, { from: FROM, days, today: TODAY, grouping });
const rowsOf = (tasks: GanttInput[], days = 28) => plan(tasks, days).groups.flatMap((g) => g.rows);

test("mondayOf は週の月曜を返す(日曜は前の月曜)", () => {
  assert.equal(mondayOf("2031-03-12"), "2031-03-10");
  assert.equal(mondayOf("2031-03-10"), "2031-03-10");
  assert.equal(mondayOf("2031-03-16"), "2031-03-10");
});

test("予定日〜締切は実線。日の番号は期間の初日を 0 に数える", () => {
  const [r] = rowsOf([t({ scheduledDate: "2031-03-13", dueDate: "2031-03-20" })]);
  assert.deepEqual(r.segments, [{ from: 3, to: 10, tone: "plan", clipL: false, clipR: false }]);
  assert.deepEqual(r.marks, [
    { at: 3, kind: "sched" },
    { at: 10, kind: "due" },
  ]);
  assert.equal(r.late, false);
});

test("締切だけは、今日から締切までの点線", () => {
  const [r] = rowsOf([t({ dueDate: "2031-03-15" })]);
  assert.deepEqual(r.segments, [{ from: 2, to: 5, tone: "lead", clipL: false, clipR: false }]);
});

test("締切を過ぎた物は、締切の先から今日までを赤で足し、上に並ぶ", () => {
  const late = t({ dueDate: "2031-03-05" });
  const soon = t({ scheduledDate: "2031-03-11" });
  const rows = rowsOf([soon, late]);
  assert.equal(rows[0].task, late);
  assert.equal(rows[0].late, true);
  // 締切(3/5)は期間の前なので印は無く、赤の帯は期間の左端で切れる
  assert.deepEqual(rows[0].segments, [{ from: 0, to: 2, tone: "late", clipL: true, clipR: false }]);
  assert.deepEqual(rows[0].marks, []);
});

test("予定日を過ぎた物は持ち越し(橙)。締切超過とは分ける", () => {
  const [r] = rowsOf([t({ scheduledDate: "2031-03-10" })]);
  assert.equal(r.carried, true);
  assert.equal(r.late, false);
  assert.deepEqual(r.segments.map((s) => [s.from, s.to, s.tone]), [[0, 2, "carry"]]);
  assert.deepEqual(r.marks, [{ at: 0, kind: "sched" }]);
});

test("締切だけで過ぎた物は、締切から今日までを赤にする(1日の実線を重ねない)", () => {
  const [r] = rowsOf([t({ dueDate: "2031-03-11" })]);
  assert.deepEqual(r.segments.map((s) => [s.from, s.to, s.tone]), [[1, 2, "late"]]);
  assert.deepEqual(r.marks, [{ at: 1, kind: "due" }]);
});

test("予定日と締切がどちらも過ぎていれば、締切超過として今日まで伸ばす", () => {
  const [r] = rowsOf([t({ scheduledDate: "2031-03-10", dueDate: "2031-03-11" })]);
  assert.equal(r.late, true);
  assert.deepEqual(
    r.segments.map((s) => [s.from, s.to, s.tone]),
    [
      [0, 1, "plan"],
      [2, 2, "late"],
    ]
  );
});

test("予定日が無く時間枠だけある物は、時間枠の日に点を打つ", () => {
  const [r] = rowsOf([t({ timeBlockStart: "2031-03-14T09:00:00" })]);
  assert.deepEqual(r.segments.map((s) => [s.from, s.to, s.tone]), [[4, 4, "plan"]]);
});

test("日付の無い物は帯にせず、数だけ返す。終わった物は数えない", () => {
  const p = plan([t({}), t({ status: "inbox" }), t({ status: "done" })]);
  assert.equal(p.undated, 2);
  assert.equal(p.groups.length, 0);
});

test("期間より後にしか帯が無い物は later、前にしか無い物は earlier に数える", () => {
  const p = plan(
    [
      t({ scheduledDate: "2031-05-01" }),
      // 締切だけで期間の後: 点線で全幅を占めないよう、出さずに later へ
      t({ dueDate: "2031-05-01" }),
      t({ status: "done", scheduledDate: "2031-02-01", doneDate: "2031-02-02" }),
    ],
    14
  );
  assert.equal(p.later, 2);
  assert.equal(p.earlier, 1);
  assert.equal(p.groups.length, 0);
});

test("予定日が期間の前で締切が後の長い帯は、両端を切って全幅に出す", () => {
  const [r] = rowsOf([t({ scheduledDate: "2031-03-01", dueDate: "2031-05-01" })], 14);
  assert.deepEqual(r.segments, [{ from: 0, to: 13, tone: "plan", clipL: true, clipR: true }]);
});

test("終わった物は予定日〜完了日を灰色で引き、完了の印を打つ", () => {
  const [r] = rowsOf([t({ status: "done", scheduledDate: "2031-03-10", dueDate: "2031-03-20", doneDate: "2031-03-11" })]);
  assert.deepEqual(r.segments.map((s) => [s.from, s.to, s.tone]), [[0, 1, "done"]]);
  assert.deepEqual(r.marks, [{ at: 1, kind: "done" }]);
  assert.equal(r.late, false);
});

test("前提は、日付が後でも後続の直前に引き上げる", () => {
  const pre = t({ scheduledDate: "2031-03-20" });
  const post = t({ scheduledDate: "2031-03-13", blockedBy: [pre.seq!] });
  const other = t({ scheduledDate: "2031-03-12" });
  const rows = rowsOf([post, pre, other]);
  assert.deepEqual(
    rows.map((r) => r.task),
    [other, pre, post]
  );
});

test("前提が輪になっていても止まらない", () => {
  const a = t({ scheduledDate: "2031-03-13" });
  const b = t({ scheduledDate: "2031-03-14", blockedBy: [a.seq!] });
  a.blockedBy = [b.seq!];
  assert.equal(rowsOf([a, b]).length, 2);
});

test("プロジェクトごとにまとめ、最初の帯が早い順。プロジェクトなしは最後", () => {
  const p = plan(
    [
      t({ project: null, scheduledDate: "2031-03-10" }),
      t({ project: "company", scheduledDate: "2031-03-14" }),
      t({ project: "private", scheduledDate: "2031-03-12" }),
    ],
    28,
    "project"
  );
  assert.deepEqual(
    p.groups.map((g) => g.label),
    ["private", "company", "プロジェクトなし"]
  );
});

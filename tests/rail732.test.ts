/**
 * #732: どの画面にも「今日のタイムライン」を出す。
 * 人間は「当日のタイムラインを常に画面のどこかに表示してほしい。タイムライン以外の画面で見れないのが不便」と頼んだ。
 * 広い画面は右の列、狭い画面とスマホは本文の上の1行(今と次)。並べ方は日のタイムラインと同じ決まり
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { DAY_MIN, hm, minuteOf, nowAndNext, railAllDay, railBlocks, railHidden } from "../components/todayRail";
import type { ApiTask } from "../components/types";

let n = 0;
const task = (title: string, extra: Partial<ApiTask> = {}): ApiTask =>
  ({
    id: `t${++n}`,
    seq: 100 + n,
    title,
    description: null,
    status: "todo",
    dueDate: null,
    scheduledDate: null,
    timeBlockStart: null,
    timeBlockEnd: null,
    estimateMin: null,
    actualMin: null,
    project: null,
    tags: [],
    priority: null,
    parentId: null,
    acceptance: null,
    links: [],
    assigneeType: "human",
    assigneeId: null,
    waitingFor: null,
    sortOrder: null,
    createdBy: "human",
    updatedBy: "human",
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    completedAt: null,
    completedBy: null,
    reviewedAt: null,
    reviewedBy: null,
    reportedAt: null,
    reportedBy: null,
    claimedBy: null,
    claimedAt: null,
    recur: null,
    recurFrom: null,
    aiDigest: null,
    aiDigestAt: null,
    sourceTaskId: null,
    steps: [],
    pinnedAt: null,
    ...extra,
  }) as ApiTask;

const DAY = "2026-11-18";
const at = (hhmm: string, day = DAY) => `${day}T${hhmm}:00`;
const block = (title: string, s: string, e: string | null, extra: Partial<ApiTask> = {}) =>
  task(title, { timeBlockStart: at(s), timeBlockEnd: e ? at(e) : null, ...extra });

test("時刻を、0時からの分にする", () => {
  assert.equal(minuteOf(at("00:00")), 0);
  assert.equal(minuteOf(at("09:30")), 570);
  assert.equal(minuteOf(at("23:45")), 1425);
  assert.equal(hm(570), "9:30");
  assert.equal(hm(5), "0:05");
  assert.equal(hm(DAY_MIN), "24:00");
});

test("その日の時間枠だけを、始まりの順に並べる。Archive と別の日は出さない", () => {
  const list = [
    block("昼", "12:00", "13:00"),
    block("朝", "09:00", "10:30"),
    block("片付けた", "08:00", "09:00", { status: "archived" }),
    task("明日の分", { timeBlockStart: at("09:00", "2026-11-19"), timeBlockEnd: at("10:00", "2026-11-19") }),
    task("時刻なし", { scheduledDate: DAY }),
  ];
  const out = railBlocks(list, [], DAY);
  assert.deepEqual(
    out.map((b) => [b.task.title, b.start, b.end]),
    [
      ["朝", 540, 630],
      ["昼", 720, 780],
    ]
  );
});

test("終わりの無い枠は60分。次の日にまたがる枠は24:00で切る。15分より短い枠は15分にする", () => {
  const out = railBlocks(
    [
      block("終わりなし", "10:00", null),
      task("夜ふかし", { timeBlockStart: at("23:00"), timeBlockEnd: at("01:00", "2026-11-19") }),
      block("一瞬", "15:00", "15:05"),
    ],
    [],
    DAY
  );
  const by = Object.fromEntries(out.map((b) => [b.task.title, [b.start, b.end]]));
  assert.deepEqual(by["終わりなし"], [600, 660]);
  assert.deepEqual(by["夜ふかし"], [1380, DAY_MIN]);
  assert.deepEqual(by["一瞬"], [900, 915]);
});

test("済んだ物と繰り返しの先の回も出す(済みは印を付け、先の回は点線のため ghost にする)", () => {
  const ghost = block("先の回", "18:00", "18:30");
  const out = railBlocks([block("済んだ", "08:00", "09:00", { status: "done" })], [ghost], DAY);
  assert.deepEqual(
    out.map((b) => [b.task.title, b.done, b.ghost]),
    [
      ["済んだ", true, false],
      ["先の回", false, true],
    ]
  );
});

test("重なる枠は横に並べる。重ならない枠は1列のまま", () => {
  const out = railBlocks(
    [block("A", "09:00", "11:00"), block("B", "10:00", "10:30"), block("C", "10:30", "12:00"), block("D", "13:00", "14:00")],
    [],
    DAY
  );
  const by = Object.fromEntries(out.map((b) => [b.task.title, [b.lane, b.lanes]]));
  assert.deepEqual(by.A, [0, 2]);
  assert.deepEqual(by.B, [1, 2]);
  // C は B が空けた列に入る(A とは重なる)
  assert.deepEqual(by.C, [1, 2]);
  assert.deepEqual(by.D, [0, 1]);
});

test("時刻の無い予定は、その日が予定日か締切の物。済んだ物と Archive は出さない", () => {
  const out = railAllDay(
    [
      task("予定の日", { scheduledDate: DAY }),
      task("締切の日", { dueDate: DAY }),
      task("済んだ", { scheduledDate: DAY, status: "done" }),
      task("片付けた", { dueDate: DAY, status: "archived" }),
      task("明日", { scheduledDate: "2026-11-19" }),
    ],
    DAY
  );
  assert.deepEqual(
    out.map((it) => [it.task.title, it.kind]),
    [
      ["予定の日", "scheduled"],
      ["締切の日", "due"],
    ]
  );
});

test("今と次: 今は始まり≦今<終わり。次は今より後で一番早い物。済んだ物と先の回は数えない", () => {
  const blocks = railBlocks(
    [
      block("済んだ朝", "09:00", "11:00", { status: "done" }),
      block("今の作業", "10:00", "11:00"),
      block("昼", "12:00", "13:00"),
      block("夕方", "17:00", "18:00"),
    ],
    [block("先の回", "11:30", "11:45")],
    DAY
  );
  const r = nowAndNext(blocks, 10 * 60 + 30);
  assert.deepEqual(
    r.now.map((b) => b.task.title),
    ["今の作業"]
  );
  assert.equal(r.next?.task.title, "昼");
  // 終わりの時刻ちょうどは、もう「今」ではない
  assert.deepEqual(nowAndNext(blocks, 11 * 60).now, []);
  // 始まりの時刻ちょうどは「今」で、「次」には入らない
  const atStart = nowAndNext(blocks, 12 * 60);
  assert.deepEqual(
    atStart.now.map((b) => b.task.title),
    ["昼"]
  );
  assert.equal(atStart.next?.task.title, "夕方");
  // 最後の枠の後は、今も次も無い
  assert.deepEqual(nowAndNext(blocks, 20 * 60), { now: [], next: null });
});

test("日のタイムラインとログインの画面では出さない。ほかの画面では出す", () => {
  assert.equal(railHidden("/timeline"), true);
  assert.equal(railHidden("/timeline/week"), true);
  assert.equal(railHidden("/login"), true);
  assert.equal(railHidden("/"), false);
  assert.equal(railHidden("/ai"), false);
  assert.equal(railHidden("/tasks"), false);
  assert.equal(railHidden("/deps"), false);
});

test("ちょうど接している枠は、重なりに数えない(別の列にいても、列の数を増やさない)", () => {
  // H は B の空けた2列目に入り、I は H の終わりにちょうど接する
  const out = railBlocks(
    [block("A", "09:00", "11:00"), block("B", "09:30", "10:30"), block("H", "10:30", "11:30"), block("I", "11:30", "12:00")],
    [],
    DAY
  );
  const by = Object.fromEntries(out.map((b) => [b.task.title, [b.lane, b.lanes]]));
  assert.deepEqual(by.H, [1, 2]);
  assert.deepEqual(by.I, [0, 1]);
});

test("次は、渡した並びによらず、いちばん早く始まる物", () => {
  const blocks = railBlocks([block("昼", "12:00", "13:00"), block("夕方", "17:00", "18:00")], [], DAY);
  const reversed = [...blocks].reverse();
  assert.equal(nowAndNext(reversed, 9 * 60).next?.task.title, "昼");
});

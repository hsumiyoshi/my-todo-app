import { test } from "node:test";
import assert from "node:assert/strict";
import { parseQuickInput } from "../lib/quickparse";

// クイック追加の時刻(時間枠)の記法。今日は 2026-10-07(水)とする
const T = "2026-10-07";

test("日の言葉と時刻と長さで、時間枠・予定日・見積りが決まる", () => {
  const p = parseQuickInput("歯医者 明日15:00 30分", T);
  assert.equal(p.title, "歯医者");
  assert.equal(p.scheduledDate, "2026-10-08");
  assert.equal(p.timeBlockStart, "2026-10-08T15:00:00");
  assert.equal(p.timeBlockEnd, "2026-10-08T15:30:00");
  assert.equal(p.estimateMin, 30);
});

test("日の言葉と時刻の間に空白があっても1つの時刻として読む", () => {
  const p = parseQuickInput("歯医者 明日 15:00", T);
  assert.equal(p.title, "歯医者");
  assert.equal(p.timeBlockStart, "2026-10-08T15:00:00");
  assert.equal(p.timeBlockEnd, "2026-10-08T16:00:00", "長さを書かなければ1時間");
  assert.equal(p.estimateMin, undefined);
});

test("M/D は今日より前なら来年。空白で分けても日と時刻を取り違えない", () => {
  assert.equal(parseQuickInput("x 10/9 9:30 1.5h", T).timeBlockEnd, "2026-10-09T11:00:00");
  assert.equal(parseQuickInput("x 1/5 10:00", T).timeBlockStart, "2027-01-05T10:00:00");
  // 実在しない日は時刻だけ読み、日は題名に残す
  const bad = parseQuickInput("x 2/30 10:00", T);
  assert.equal(bad.title, "x 2/30");
  assert.equal(bad.timeBlockStart, "2026-10-07T10:00:00");
});

test("範囲は長さと見積りになる。終わりが開始以前なら範囲を捨てて1時間", () => {
  const p = parseQuickInput("会議 15:00-16:30 #work", T);
  assert.deepEqual([p.timeBlockStart, p.timeBlockEnd, p.estimateMin, p.tags], ["2026-10-07T15:00:00", "2026-10-07T16:30:00", 90, ["work"]]);
  assert.equal(parseQuickInput("x 23:30-24:00", T).timeBlockEnd, "2026-10-07T24:00:00");
  assert.equal(parseQuickInput("x 16:00-15:00", T).timeBlockEnd, "2026-10-07T17:00:00");
});

test("日の無い時刻は sched: の日に置く", () => {
  const p = parseQuickInput("調べる sched:2026-10-10 14:00", T);
  assert.equal(p.scheduledDate, "2026-10-10");
  assert.equal(p.timeBlockStart, "2026-10-10T14:00:00");
});

test("時刻の無い長さや、時刻でない語は題名に残す", () => {
  assert.equal(parseQuickInput("腹筋 30分", T).title, "腹筋 30分");
  assert.equal(parseQuickInput("腹筋 30分", T).estimateMin, undefined);
  assert.equal(parseQuickInput("iMac:整理", T).title, "iMac:整理");
  assert.equal(parseQuickInput("x 25:00", T).title, "x 25:00");
  assert.equal(parseQuickInput("x 25:00", T).timeBlockStart, undefined);
});

test("受け入れ条件の後ろの記法と一緒でも時刻を読む", () => {
  const p = parseQuickInput("x 15:00 ac: 条件 @ai", T);
  assert.equal(p.acceptance, "条件");
  assert.equal(p.assigneeType, "ai");
  assert.equal(p.timeBlockStart, "2026-10-07T15:00:00");
});

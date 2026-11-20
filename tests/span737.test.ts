/**
 * #737: 期間の印。予定日を始まり、締切を終わりとする、日をまたぐタスク。
 * 人間は「#723 のような期間にまたがるタスクは、終わるまでずっとリストに出続ける」と書き、案A(期間の印)を選んだ。
 * 期間の間は持ち越しにも決め直しにも数えず、ホームの「期間中」に1行だけ出す。終わりの日はふだんの「締切 今日」
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { hasSpan, inSpan, spanBlocked, spanDaysLeft, spanLabel } from "../lib/span";
import { startOverdue, type StartTask } from "../lib/dailyStart";
import { rankOf, type ThreeTask } from "../lib/todayThree";
import { createTask, getTask, updateTask } from "../lib/tasks";

const DAY = "2026-11-20";
const span = (extra: Partial<StartTask & ThreeTask> = {}) => ({
  id: `s${Math.random()}`,
  seq: 1,
  title: "二人三脚の会議",
  status: "todo",
  assigneeType: "human",
  waitingFor: null,
  dueDate: "2026-11-27",
  scheduledDate: "2026-11-18",
  timeBlockStart: null,
  priority: null,
  createdAt: "2026-11-17T00:00:00Z",
  reportedAt: null,
  span: true,
  ...extra,
});

test("印が効くのは、印があり、予定日と締切がそろい、予定日 ≦ 締切の時だけ", () => {
  assert.equal(hasSpan(span()), true);
  assert.equal(hasSpan(span({ span: false })), false);
  assert.equal(hasSpan(span({ dueDate: null })), false);
  assert.equal(hasSpan(span({ scheduledDate: null })), false);
  assert.equal(hasSpan(span({ scheduledDate: "2026-11-28" })), false);
  assert.equal(hasSpan(span({ scheduledDate: "2026-11-27" })), true);
});

test("期間の中は、始まり ≦ 日 < 終わり。始まりの前と終わりの日は入れない", () => {
  const t = span();
  assert.equal(inSpan(t, "2026-11-17"), false);
  assert.equal(inSpan(t, "2026-11-18"), true);
  assert.equal(inSpan(t, DAY), true);
  assert.equal(inSpan(t, "2026-11-26"), true);
  assert.equal(inSpan(t, "2026-11-27"), false);
  assert.equal(inSpan(t, "2026-11-28"), false);
  assert.equal(inSpan(span({ span: false }), DAY), false);
});

test("残りの日数と札の言葉", () => {
  assert.equal(spanDaysLeft(span(), DAY), 7);
  assert.equal(spanDaysLeft(span(), "2026-11-26"), 1);
  assert.equal(spanLabel(span(), DAY), "期間 〜11/27・残り7日");
  // 月をまたいでも数える
  assert.equal(spanDaysLeft(span({ dueDate: "2026-12-02" }), "2026-11-29"), 3);
});

test("朝の「持ち越しを決め直す」: 期間の間は出さない。印の無い物と、終わりを過ぎた物は出す", () => {
  const inside = span({ id: "in" });
  const plain = span({ id: "plain", span: false });
  const ended = span({ id: "ended", dueDate: "2026-11-19" });
  const ids = startOverdue([inside, plain, ended], DAY).map((t) => t.id);
  assert.deepEqual(ids.sort(), ["ended", "plain"]);
});

test("今日の3つの案: 期間の間は「今日の予定」にせず、「期間中」として後ろの順位に置く", () => {
  const r = rankOf(span(), DAY, new Set(), []);
  assert.deepEqual(r, { rank: 6, reason: "期間中 〜11/27" });
  // 印が無ければ、持ち越しの予定として前に出る
  assert.equal(rankOf(span({ span: false }), DAY, new Set(), [])?.rank, 1);
  // 終わりが3日以内なら、締切の近い物として先頭に出る
  assert.equal(rankOf(span(), "2026-11-25", new Set(), [])?.reason, "締切 11/27");
});

test("台帳: 起票と更新で印を残す。外すこともできる", () => {
  const t = createTask({ title: "SP737 2週間の取り組み", status: "todo", scheduledDate: "2026-11-18", dueDate: "2026-11-27", span: true }, "human");
  assert.equal(getTask(t.id)?.span, true);
  updateTask(t.id, { span: false }, "human");
  assert.equal(getTask(t.id)?.span, false);
  updateTask(t.id, { span: true }, "ai:claude-code:sp737");
  assert.equal(getTask(t.id)?.span, true);
  const plain = createTask({ title: "SP737 ふだんの物", status: "todo" }, "human");
  assert.equal(getTask(plain.id)?.span, false);
});

test("台帳: 印は真偽だけを受ける(文字は断る)", () => {
  const t = createTask({ title: "SP737 型", status: "todo" }, "human");
  assert.throws(() => updateTask(t.id, { span: "yes" as unknown as boolean }, "human"), /span/);
});

// #789: 日付が片方だけの時に箱が消え、人間は「期間の設定が消えた」と思った。
// 箱はいつも出し、押せない時は、何を入れれば選べるかを言う
test("詳細の「期間にする」: 予定と締切がそろい、予定が前の時だけ押せる。押せない時は理由を言う", () => {
  assert.equal(spanBlocked("2026-11-18", "2026-11-27"), "");
  assert.equal(spanBlocked("2026-11-26", "2026-11-27"), "", "1日違いでも押せる");
  assert.equal(spanBlocked(null, "2026-11-27"), "予定と締切を入れると選べます");
  assert.equal(spanBlocked("2026-11-18", null), "予定と締切を入れると選べます");
  assert.equal(spanBlocked("", ""), "予定と締切を入れると選べます", "フォームの空の欄");
  assert.equal(spanBlocked("2026-11-27", "2026-11-27"), "予定を締切より前の日にすると選べます", "同じ日");
  assert.equal(spanBlocked("2026-11-28", "2026-11-27"), "予定を締切より前の日にすると選べます", "予定が後");
});

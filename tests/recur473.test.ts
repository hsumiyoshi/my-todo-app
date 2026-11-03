/** #473 繰り返しの選択肢: 曜日指定(dow:135)・第N◯曜日(nth:22)・毎年(12m)と、画面に出す名前 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { nextDow, nextNth, nthOfDate, nthWeekdayOf, RECUR_PATTERN, recurLabel } from "../lib/recur";
import { completeTask, createTask, listTasks, nextRecurrence, reviewTask, updateTask, ValidationError } from "../lib/tasks";
import { reportAndApprove } from "./reports";
import { parseQuickInput } from "../lib/quickparse";

test("曜日指定: その日より後で、選んだ曜日のうち最初の日", () => {
  // 2026-11-03 は火曜
  assert.equal(nextDow("2026-11-03", "135"), "2026-11-04");
  // 金曜の次は、翌週の月曜
  assert.equal(nextDow("2026-11-06", "135"), "2026-11-09");
  // 曜日が1つなら、ちょうど1週後
  assert.equal(nextDow("2026-11-02", "1"), "2026-11-09");
  // 日曜(0)と土曜(6)も選べる
  assert.equal(nextDow("2026-11-03", "06"), "2026-11-07");
  assert.equal(nextRecurrence("2026-11-03", "dow:135", "2026-11-03"), "2026-11-04");
  // 今日を過ぎるまで進める
  assert.equal(nextRecurrence("2026-11-02", "dow:15", "2026-11-06"), "2026-11-09");
});

test("第N◯曜日: その月の第N・最終の曜日と、その日より後で最初の回", () => {
  // 2026年11月は日曜始まり。第2火曜は 11/10、最終金曜は 11/27(11/30 は月曜)
  assert.equal(nthWeekdayOf(2026, 11, "2", 2), "2026-11-10");
  assert.equal(nthWeekdayOf(2026, 11, "L", 5), "2026-11-27");
  assert.equal(nthWeekdayOf(2026, 11, "1", 0), "2026-11-01");
  // その月の分がまだ先ならその月、過ぎていれば翌月。12月の次は翌年の1月
  assert.equal(nextNth("2026-11-05", "2", 2), "2026-11-10");
  assert.equal(nextNth("2026-11-10", "2", 2), "2026-12-08");
  assert.equal(nextNth("2026-12-08", "2", 2), "2027-01-12");
  assert.equal(nextRecurrence("2026-11-27", "nth:L5", "2026-11-27"), "2026-12-25");
});

test("第何週か: 29日以降は最終にする(第5の無い月があるため)", () => {
  assert.equal(nthOfDate("2026-11-10"), "2");
  assert.equal(nthOfDate("2026-11-07"), "1");
  assert.equal(nthOfDate("2026-11-28"), "4");
  assert.equal(nthOfDate("2026-11-29"), "L");
});

test("書き方: 曜日は 0〜6、第は 1〜4 か L だけを受ける", () => {
  for (const ok of ["dow:1", "dow:0123456", "nth:22", "nth:L5", "nth:10", "12m", "3d", "lastbizday"]) assert.ok(RECUR_PATTERN.test(ok), ok);
  for (const ng of ["dow:", "dow:7", "dow:01234567", "nth:52", "nth:L7", "nth:2", "dow:1 ", "week:1"]) assert.ok(!RECUR_PATTERN.test(ng), ng);
  assert.throws(() => createTask({ title: "x", recur: "dow:8" }, "human"), (e: unknown) => e instanceof ValidationError && /recur/.test(e.message));
  // クイック入力も同じ書き方を受ける。受けない書き方は題名に残す
  const q = parseQuickInput("ゴミ出し every:dow:14", "2026-11-03");
  assert.deepEqual([q.title, q.recur], ["ゴミ出し", "dow:14"]);
  const bad = parseQuickInput("ゴミ出し every:dow:9", "2026-11-03");
  assert.deepEqual([bad.title, bad.recur], ["ゴミ出し every:dow:9", undefined]);
});

test("画面の名前: 曜日・第N◯曜日・間隔・毎年", () => {
  assert.equal(recurLabel("dow:135"), "毎週 月・水・金");
  assert.equal(recurLabel("dow:60"), "毎週 日・土");
  assert.equal(recurLabel("nth:22"), "毎月 第2火曜");
  assert.equal(recurLabel("nth:L5"), "毎月 最終金曜");
  assert.equal(recurLabel("3d"), "3日ごと");
  assert.equal(recurLabel("2w"), "2週ごと");
  assert.equal(recurLabel("6m"), "6か月ごと");
  assert.equal(recurLabel("12m"), "毎年");
  assert.equal(recurLabel("weekday"), "平日");
});

const nextOf = (title: string, id: string) => listTasks({ statuses: ["backlog", "todo"] }).find((x) => x.title === title && x.id !== id);

test("曜日指定の次回分: 予定日は次の曜日へ、締切は予定日との差を保つ", () => {
  // 2099-11-02 は月曜。予定 月・締切 水 で、月・金の繰り返し
  const t = createTask({ title: "R473 月金", status: "todo", recur: "dow:15", scheduledDate: "2099-11-02", dueDate: "2099-11-04" }, "human");
  updateTask(t.id, { status: "done" }, "human");
  const next = nextOf("R473 月金", t.id);
  assert.ok(next, "次回分ができる");
  assert.deepEqual([next!.scheduledDate, next!.dueDate, next!.recur], ["2099-11-06", "2099-11-08", "dow:15"]);
});

test("第N◯曜日の次回分: 翌月の同じ第N◯曜日。締切だけの回も進む", () => {
  const t = createTask({ title: "R473 第2火曜", status: "todo", recur: "nth:22", scheduledDate: "2099-11-10", dueDate: "2099-11-10" }, "human");
  updateTask(t.id, { status: "done" }, "human");
  const next = nextOf("R473 第2火曜", t.id);
  assert.deepEqual([next?.scheduledDate, next?.dueDate], ["2099-12-08", "2099-12-08"]);
  // 締切だけの回は、予定日も締切も次の第2火曜
  const d = createTask({ title: "R473 締切だけ", status: "todo", recur: "nth:22", dueDate: "2099-11-10" }, "human");
  updateTask(d.id, { status: "done" }, "human");
  const n2 = nextOf("R473 締切だけ", d.id);
  assert.deepEqual([n2?.scheduledDate, n2?.dueDate], ["2099-12-08", "2099-12-08"]);
});

test("第N◯曜日: 報告待ちの回を差し戻しで今日へ寄せて完了しても、次の回は寄せる前の予定日から数える", () => {
  const AI = "ai:claude-code:r473";
  const t = createTask(
    { title: "R473 寄せた回", status: "todo", assigneeType: "ai", recur: "nth:22", acceptance: "済ませた", scheduledDate: "2099-11-10", dueDate: "2099-11-10" },
    "human"
  );
  updateTask(t.id, { status: "doing" }, AI);
  completeTask(t.id, "済ませた", AI);
  reviewTask(t.id, "reject", "やり直し", "human");
  updateTask(t.id, { status: "doing" }, AI);
  reportAndApprove(t.id, AI);
  const next = nextOf("R473 寄せた回", t.id);
  assert.deepEqual([next?.scheduledDate, next?.dueDate], ["2099-12-08", "2099-12-08"]);
});

/**
 * #1021: 予定日(やる日)を締切より後へ動かしたら、締切も同じ日へ動かす。
 * 人間は「予定を締め切り以降にしたら締切日も連動して変わって欲しい」と書いた。
 * 一覧の移動(rescheduleTask)は前から揃えていたが、詳細の日付・時刻の移動・今日の始め・週次・Inbox では締切が残った。
 * 台帳は人間の更新で揃え、定型の記録を残す。AI の更新では揃えない(締切は外部との約束)。Backlog の浮上日でも揃えない
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { createTask, followDueToSchedule, getTask, updateTask } from "../lib/tasks";
import { dueFollowBack, dueFollowPatch } from "../components/taskActions";
import type { ApiTask } from "../components/types";

const AI = "ai:claude-code:d1021";
const notes = (id: string) =>
  getDb()
    .all<{ actor: string; detail: string }>(sql`SELECT actor, detail FROM activity_log WHERE task_id = ${id} AND action = 'comment' ORDER BY id`)
    .map((r) => JSON.parse(r.detail) as { text: string; kind?: string });

test("決まり: 人間が予定日を締切より後にした時だけ、締切を同じ日にする", () => {
  const p = (scheduledDate?: string, dueDate?: string, status?: string) => ({ scheduledDate, dueDate, status });
  const ex = { dueDate: "2026-12-05", status: "todo" };
  let patch: { scheduledDate?: string; dueDate?: string; status?: string } = p("2026-12-08");
  assert.equal(followDueToSchedule(patch, ex, "human"), true);
  assert.equal(patch.dueDate, "2026-12-08");
  patch = p("2026-12-05");
  assert.equal(followDueToSchedule(patch, ex, "human"), false, "締切と同じ日は動かさない");
  assert.equal(patch.dueDate, undefined);
  assert.equal(followDueToSchedule(p("2026-12-04"), ex, "human"), false, "締切より前は動かさない");
  assert.equal(followDueToSchedule(p("2026-12-08"), ex, AI), false, "AI の更新では動かさない");
  patch = p("2026-12-08", "2026-12-06");
  assert.equal(followDueToSchedule(patch, ex, "human"), false, "締切も送った時は、送ったとおり");
  assert.equal(patch.dueDate, "2026-12-06");
  assert.equal(followDueToSchedule(p("2026-12-08"), { dueDate: null, status: "todo" }, "human"), false, "締切が無ければ何もしない");
  assert.equal(followDueToSchedule(p(""), ex, "human"), false, "予定日を消した時は何もしない");
  assert.equal(followDueToSchedule(p("2026-12-08"), { ...ex, status: "backlog" }, "human"), false, "Backlog の浮上日では動かさない");
  assert.equal(followDueToSchedule(p("2026-12-08", undefined, "backlog"), ex, "human"), false, "Backlog へ移す時も動かさない");
  assert.equal(followDueToSchedule(p("2026-12-08", undefined, "todo"), { ...ex, status: "backlog" }, "human"), true, "Backlog から Todo へ出す時は動かす");
});

test("台帳: 人間が詳細で予定日を動かすと、締切も揃い、一覧の移動と同じ記録を残す", () => {
  const t = createTask({ title: "D1021 見積もりを出す", status: "todo", scheduledDate: "2026-12-03", dueDate: "2026-12-05" }, "human");
  const after = updateTask(t.id, { scheduledDate: "2026-12-09" }, "human")!;
  assert.equal(after.scheduledDate, "2026-12-09");
  assert.equal(after.dueDate, "2026-12-09");
  const n = notes(t.id).filter((x) => x.text.startsWith("📅"));
  assert.deepEqual(n.map((x) => [x.text, x.kind]), [["📅 予定を動かしたため締切を 12/09 に変更", "note"]]);
  // 締切より前へ戻しても、締切は動かない(延ばした締切を勝手に縮めない)
  assert.equal(updateTask(t.id, { scheduledDate: "2026-12-04" }, "human")!.dueDate, "2026-12-09");
  assert.equal(notes(t.id).filter((x) => x.text.startsWith("📅")).length, 1);
});

test("台帳: 時刻を締切より後の日へ置くと、予定日がそろい、締切も揃う", () => {
  const t = createTask({ title: "D1021 時刻を置く", status: "todo", dueDate: "2026-12-05" }, "human");
  const after = updateTask(t.id, { timeBlockStart: "2026-12-07T10:00:00", timeBlockEnd: "2026-12-07T11:00:00" }, "human")!;
  assert.equal(after.scheduledDate, "2026-12-07");
  assert.equal(after.dueDate, "2026-12-07");
});

test("台帳: AI が予定日を締切より後にしても、締切は動かない。記録も残さない", () => {
  const t = createTask({ title: "D1021 AI の予定", status: "todo", dueDate: "2026-12-05", assigneeType: "ai", assigneeId: "claude-code:d1021" }, "human");
  const after = updateTask(t.id, { scheduledDate: "2026-12-09" }, AI)!;
  assert.equal(after.scheduledDate, "2026-12-09");
  assert.equal(after.dueDate, "2026-12-05");
  assert.equal(notes(t.id).filter((x) => x.text.startsWith("📅")).length, 0);
});

test("台帳: 締切も送った更新(一覧の移動)は送ったとおり。台帳は記録を重ねない", () => {
  const t = createTask({ title: "D1021 一覧で動かす", status: "todo", dueDate: "2026-12-05" }, "human");
  const after = updateTask(t.id, { scheduledDate: "2026-12-09", dueDate: "2026-12-09" }, "human")!;
  assert.equal(after.dueDate, "2026-12-09");
  assert.equal(notes(t.id).length, 0, "記録は一覧の側が送る(note)。台帳は足さない");
  const kept = updateTask(t.id, { scheduledDate: "2026-12-12", dueDate: "2026-12-10" }, "human")!;
  assert.equal(kept.dueDate, "2026-12-10", "締切を予定より前に送った時も、送ったとおり");
});

test("台帳: Backlog の浮上日を締切より後にしても、締切は動かない", () => {
  const t = createTask({ title: "D1021 寝かせる", status: "backlog", dueDate: "2026-12-01" }, "human");
  const after = updateTask(t.id, { scheduledDate: "2026-12-15" }, "human")!;
  assert.equal(after.dueDate, "2026-12-01");
  assert.equal(getTask(t.id)!.dueDate, "2026-12-01");
});

test("画面の部品: 揃える欄と記録、取り消しの欄", () => {
  const t = { dueDate: "2026-12-05" } as ApiTask;
  const f = dueFollowPatch(t, "2026-12-08");
  assert.equal(f.dueDate, "2026-12-08");
  assert.equal(f.note, "📅 予定を動かしたため締切を 12/08 に変更");
  assert.match(f.noteKey ?? "", /^k[0-9a-z]+$/);
  assert.deepEqual(dueFollowPatch(t, "2026-12-05"), {}, "同じ日は揃えない");
  assert.deepEqual(dueFollowPatch(t, "2026-12-01"), {});
  assert.deepEqual(dueFollowPatch(t, null), {});
  assert.deepEqual(dueFollowPatch({ dueDate: null } as ApiTask, "2026-12-08"), {});
  const back = dueFollowBack(t, f);
  assert.equal(back.dueDate, "2026-12-05");
  assert.equal(back.note, "📅 締切の変更を取り消した(12/05 に戻した)");
  assert.equal(back.noteKey, `${f.noteKey}u`);
  assert.deepEqual(dueFollowBack(t, {}), {}, "揃えていなければ戻す物も無い");
});

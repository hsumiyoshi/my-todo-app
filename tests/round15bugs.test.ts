/**
 * 15回目の QA が見つけたバグを固定するテスト。直す前のコード(2f01b53)では失敗した。
 * 取り下げで戻した作業中の記録・取り下げの記録と読み落とし・差し戻しの引き継ぎ先・タイムブロックの境界
 */
import "./setup";
import { reportAndApprove, reportWithOpenNext } from "./reports";
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog, tasks } from "../lib/schema";
import {
  claimTask, completeTask, createTask, getTask, lastDoingBy, listTasks, releaseStaleAssignments, reviewTask,
  revertStatus, updateTask,
} from "../lib/tasks";
import { askQuestion } from "../lib/questions";

const AI1 = "ai:claude-code:alpha";
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const backdate = (id: string, f: Record<string, unknown>) => getDb().update(tasks).set(f).where(eq(tasks.id, id)).run();
const successors = (id: string) => getDb().select().from(tasks).where(eq(tasks.recurFrom, id)).all();
const humanSays = (id: string, text: string) =>
  getDb()
    .insert(activityLog)
    .values({ taskId: id, actor: "human", action: "comment", detail: JSON.stringify({ text }), createdAt: new Date(Date.now() + 5).toISOString() })
    .run();

test("B15-1 取り下げで作業中へ戻した記録を「AIが作業中にした」に数えない(占有切れで人間の作業中を Todo に落とさない)", () => {
  const t = createTask({ title: "人間の作業", status: "todo" }, "human");
  updateTask(t.id, { status: "doing" }, "human");
  claimTask(t.id, AI1);
  askQuestion(t.id, "どうする?", undefined, AI1);
  updateTask(t.id, { status: "doing" }, AI1); // 自分の質問を取り下げ(占有が戻る)
  assert.equal(lastDoingBy(t.id), "human");
  backdate(t.id, { claimedAt: ago(25) });
  releaseStaleAssignments();
  const after = getTask(t.id)!;
  assert.equal(after.status, "doing", "人間の作業中は残す(占有だけ外す)");
  assert.equal(after.claimedBy, null);
});

test("B15-1b 占有なしの取り下げの後に claim だけして止まっても、人間の作業中を Todo に落とさない", () => {
  const t = createTask({ title: "人間の作業", status: "todo" }, "human");
  updateTask(t.id, { status: "doing" }, "human");
  askQuestion(t.id, "?", undefined, AI1);
  updateTask(t.id, { status: "todo" }, AI1); // 取り下げ(占有なしで作業中へ)
  claimTask(t.id, AI1);
  backdate(t.id, { claimedAt: ago(25) });
  releaseStaleAssignments();
  assert.equal(getTask(t.id)?.status, "doing");
});

test("B15-2 読み落とし: 質問を取り下げても、質問前の人間の指示は読み落としに数える", () => {
  const t = createTask({ title: "委任", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  humanSays(t.id, "指示A");
  askQuestion(t.id, "質問", undefined, AI1);
  updateTask(t.id, { status: "doing" }, AI1); // 取り下げ(withdraw の記録は自分の返事ではない)
  const r = completeTask(t.id, "やった", AI1);
  assert.equal(r?.unreadHumanComment, "指示A");
});

test("B15-3 差し戻しの引き継ぎ: Archive した次回分を飛ばし、作り直した開いている次回分へ引き継ぐ", () => {
  const a = createTask({ title: "日課", status: "todo", assigneeType: "ai", recur: "day" }, "human");
  updateTask(a.id, { status: "doing" }, AI1);
  reportAndApprove(a.id, AI1, "1回目");
  const [b] = successors(a.id);
  updateTask(b.id, { status: "archived" }, "human"); // 次回分を片付けた
  // 完了を手で開き直す(取り消しのトーストは報告待ちへ戻すので、状態を選んで戻す。#459)
  updateTask(a.id, { status: "todo" }, "human");
  updateTask(a.id, { status: "doing" }, AI1);
  reportWithOpenNext(a.id, AI1, "2回目");
  const b2 = successors(a.id).find((s) => s.status === "backlog")!;
  assert.ok(b2);
  reviewTask(a.id, "reject", "やり直し", "human");
  assert.equal(getTask(a.id)?.status, "done", "前の回は完了のまま判断済みにする");
  assert.equal(getTask(b2.id)?.status, "todo", "開いている次回分へ引き継ぐ");
  assert.equal(listTasks({ statuses: ["todo", "doing", "backlog", "inbox"] }).filter((t) => t.title === "日課").length, 1);
});

test("B15-4 タイムブロック: 開始を消したら、同時に指定した終わりも残さない。終わりだけの起票も通さない", () => {
  const t = createTask({ title: "b", status: "todo", timeBlockStart: "2026-10-05T10:00:00", timeBlockEnd: "2026-10-05T11:00:00" }, "human");
  const u = updateTask(t.id, { timeBlockStart: "", timeBlockEnd: "2026-10-05T12:00:00" }, "human")!;
  assert.equal(u.timeBlockEnd, null);
  const c = createTask({ title: "c", status: "todo", timeBlockEnd: "2026-10-05T12:00:00" }, "human");
  assert.equal(c.timeBlockEnd, null);
  assert.throws(() => createTask({ title: "d", status: "todo", timeBlockStart: "2026-02-31T10:00:00" }, "human"));
});

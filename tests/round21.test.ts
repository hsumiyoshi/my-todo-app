/**
 * 21回目のレビュー対応のテスト。
 * 読み落としのある日課の自動承認・前のセッションへの指示・回答先の共有・片付けの印の揃え方・紛らわしい選択肢の絞り込みを固定する
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog } from "../lib/schema";
import { addComment, archiveRequestPending, claimTask, completeTask, createTask, getTask, updateTask } from "../lib/tasks";
import { answerQuestion, answerViaCommentWithTask, askQuestion } from "../lib/questions";
import { pickAnswerTarget } from "../lib/answerTarget";
import { sessionView } from "../lib/aiView";

const AI1 = "ai:claude-code:r21a";
const AI2 = "ai:claude-code:r21b";
const spreadLogs = (id: string) => {
  const base = Date.now() - 60_000;
  const logs = getDb().select().from(activityLog).where(eq(activityLog.taskId, id)).all();
  logs.sort((a, b) => a.id - b.id).forEach((l, i) =>
    getDb().update(activityLog).set({ createdAt: new Date(base + i * 10).toISOString() }).where(eq(activityLog.id, l.id)).run()
  );
};

test("作業中の指示を読まずに完了した日課は、読み落としを返し、報告として人間の番に残す", () => {
  const t = createTask({ title: "読み落としの日課", status: "todo", assigneeType: "ai", recur: "day", acceptance: "出力がある" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  addComment(t.id, "今日は返品も入れて", "human");
  spreadLogs(t.id);
  const res = completeTask(t.id, "やった", AI1)!;
  assert.equal(res.task.reviewedAt, null);
  assert.equal(res.unreadHumanComment, "今日は返品も入れて");
});

test("読み落としの無い日課も自動承認しない。人間が「完了にする」を選ぶまで報告として残る(#268)", () => {
  const t = createTask({ title: "ふつうの日課", status: "todo", assigneeType: "ai", recur: "day", acceptance: "出力がある" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  const res = completeTask(t.id, "やった", AI1)!;
  assert.equal(res.unreadHumanComment, undefined);
  assert.equal(res.task.reviewedAt, null);
  assert.equal(getTask(t.id)?.reviewedBy, null);
});

test("前のセッションへの指示は、引き継いだセッションの作業中の欄と完了の知らせに出す", () => {
  const t = createTask({ title: "引き継ぎ", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  addComment(t.id, "Xも直して", "human");
  updateTask(t.id, { status: "todo" }, "system");
  spreadLogs(t.id);
  updateTask(t.id, { status: "doing" }, AI2);
  const item = sessionView(AI2).buckets.inProgress.find((i) => i.id === t.id);
  assert.deepEqual(item?.detail?.earlierInstructions, ["Xも直して"]);
  assert.equal(completeTask(t.id, "やった", AI2)!.unreadHumanComment, "Xも直して");
});

test("コメント欄の回答先は画面と台帳で同じ関数で決める(否定の文は最も古い質問へ)", () => {
  const open = [{ id: 1, options: ["CSV", "JSON"] }, { id: 2, options: ["Archive する", "続ける"] }];
  assert.equal(pickAnswerTarget(open, "アーカイブはしないで続けて")?.id, 1);
  assert.equal(pickAnswerTarget(open, "Archive する")?.id, 2);
  assert.equal(pickAnswerTarget(open, "続ける")?.id, 2);
  const t = createTask({ title: "宛先の共有", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  const q1 = askQuestion(t.id, "形式は?", ["CSV", "JSON"], AI1);
  askQuestion(t.id, "まだ要る?", ["Archive する", "続ける"], AI1);
  assert.equal(answerViaCommentWithTask(t.id, "アーカイブはしないで続けて", "human")?.question.id, q1.id);
});

test("片付けを望んだらしい回答の後の書き足しは、片付け以外の選択肢と同じ言葉の時だけ聞き直しの印を外す", () => {
  const t = createTask({ title: "書き足し", status: "todo", assigneeType: "ai" }, "human");
  answerQuestion(askQuestion(t.id, "まだ要る?", ["Archive する", "続ける"], AI1).id, "アーカイブして", "human");
  assert.equal(archiveRequestPending(t.id), true);
  spreadLogs(t.id);
  // 22回目: 何を書き足しても外れ、AIが再開していた
  addComment(t.id, "お願いします", "human");
  assert.equal(archiveRequestPending(t.id), true);
  addComment(t.id, "続ける", "human");
  assert.equal(archiveRequestPending(t.id), false);
});

test("回答を受け取った後も、片付けを望んだらしい委任には delegatedTodo で印を付ける", () => {
  const t = createTask({ title: "受け取り後の印", status: "todo", assigneeType: "ai" }, "human");
  answerQuestion(askQuestion(t.id, "まだ要る?", ["Archive する", "続ける"], AI1).id, "アーカイブして", "human");
  spreadLogs(t.id);
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "todo" }, AI1);
  const item = sessionView(AI2).buckets.delegatedTodo.find((i) => i.id === t.id);
  assert.equal(item?.detail?.archiveRequested, true);
});

test("作業の中身や否定の選択肢は受け付け、片付けの語と動詞だけの物は断る", () => {
  const t = createTask({ title: "選択肢の絞り込み", status: "todo", assigneeType: "ai" }, "human");
  for (const ok of ["アーカイブ形式(zip)で保存", "Archive ブランチに残す", "アーカイブ用バケットへ移す", "Archive しない", "アーカイブせず続ける"]) {
    askQuestion(t.id, "どうする?", [ok, "続ける"], AI1);
    updateTask(t.id, { status: "todo" }, AI1);
  }
  for (const ng of ["アーカイブへ移す", "Archive へ", "アーカイブしておく", "Archive する(重複なので)"]) {
    assert.throws(() => askQuestion(t.id, "どうする?", [ng, "続ける"], AI1), /紛らわしい/, ng);
  }
  assert.equal(getTask(t.id)!.status, "todo");
});

/**
 * 22回目のレビュー対応のテスト。
 * 手放した日課の読み落とし・片付けの書き足し・作業中の欄の印・検収に落ちた理由・作業の中身の選択肢を固定する
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog } from "../lib/schema";
import { addComment, archiveByFollowUp, archiveRequestPending, claimTask, completeTask, createTask, getTask, updateTask } from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { sessionView } from "../lib/aiView";

const AI1 = "ai:claude-code:r22a";
const AI2 = "ai:claude-code:r22b";
const spreadLogs = (id: string) => {
  const base = Date.now() - 60_000;
  const logs = getDb().select().from(activityLog).where(eq(activityLog.taskId, id)).all();
  logs.sort((a, b) => a.id - b.id).forEach((l, i) =>
    getDb().update(activityLog).set({ createdAt: new Date(base + i * 10).toISOString() }).where(eq(activityLog.id, l.id)).run()
  );
};
const daily = (title: string) => createTask({ title, status: "todo", assigneeType: "ai", recur: "day", acceptance: "出力がある" }, "human");

test("前のセッションが手放した日課の指示は、別のセッションの完了で読み落としに数え、自動承認しない", () => {
  const t = daily("手放した日課");
  updateTask(t.id, { status: "doing" }, AI1);
  addComment(t.id, "先月分も入れて", "human");
  updateTask(t.id, { status: "todo" }, AI1);
  spreadLogs(t.id);
  updateTask(t.id, { status: "doing" }, AI2);
  assert.deepEqual(sessionView(AI2).buckets.inProgress.find((i) => i.id === t.id)?.detail?.earlierInstructions, ["先月分も入れて"]);
  const res = completeTask(t.id, "やった", AI2)!;
  assert.equal(res.autoApproved, false);
  assert.match(res.manualReviewReason ?? "", /先月分も入れて/);
  // 履歴にも理由を残す(検収の時に人間が見られる)
  const notes = getDb().select().from(activityLog).where(eq(activityLog.taskId, t.id)).all().filter((l) => (l.detail ?? "").includes("自動承認していません"));
  assert.equal(notes.length, 1);
});

test("同じ名前のセッションが再起動して完了しても、手放す前の指示を読み落としに数える", () => {
  const t = daily("同じ名前の再起動");
  updateTask(t.id, { status: "doing" }, AI1);
  addComment(t.id, "返品も入れて", "human");
  updateTask(t.id, { status: "todo" }, AI1);
  spreadLogs(t.id);
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "doing" }, AI1);
  assert.equal(completeTask(t.id, "やった", AI1)!.unreadHumanComment, "返品も入れて");
});

test("着手前に今日の回へ書いた指示も、作業中の欄に出して読み落としに数える", () => {
  const t = daily("着手前の指示");
  addComment(t.id, "今日は速報値で", "human");
  spreadLogs(t.id);
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "doing" }, AI1);
  assert.deepEqual(sessionView(AI1).buckets.inProgress.find((i) => i.id === t.id)?.detail?.earlierInstructions, ["今日は速報値で"]);
  assert.equal(completeTask(t.id, "やった", AI1)!.autoApproved, false);
});

test("AIが返した後の指示だけを数える(返した指示は読み落としにしない)", () => {
  const t = daily("返した指示");
  updateTask(t.id, { status: "doing" }, AI1);
  addComment(t.id, "先月分も入れて", "human");
  addComment(t.id, "了解、入れます", AI1);
  spreadLogs(t.id);
  assert.equal(completeTask(t.id, "やった", AI1)!.autoApproved, true);
});

test("片付けを望んだらしい回答の後の「Archive する」の書き足しで、その場で片付ける", () => {
  const t = createTask({ title: "書き足しで片付け", status: "todo", assigneeType: "ai" }, "human");
  answerQuestion(askQuestion(t.id, "まだ要る?", ["Archive する", "続ける"], AI1).id, "アーカイブして", "human");
  spreadLogs(t.id);
  assert.equal(archiveByFollowUp(t.id, "お願いします", "human"), null);
  assert.equal(archiveRequestPending(t.id), true);
  assert.equal(archiveByFollowUp(t.id, "Archive する", "human")?.status, "archived");
});

test("回答で作業中と占有が戻った人間担当にも、片付けを望んだらしい回答の印を作業中の欄で付ける", () => {
  const t = createTask({ title: "占有が戻る", status: "todo" }, "human");
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "doing" }, AI1);
  answerQuestion(askQuestion(t.id, "片付けますか?", ["Archive する", "続ける"], AI1).id, "中止になったのでアーカイブで", "human");
  const item = sessionView(AI1).buckets.inProgress.find((i) => i.id === t.id);
  assert.equal(item?.detail?.archiveRequested, true);
});

test("「Archive する」の後に作業の語が続く選択肢は通し、括弧の理由が続く物は断る", () => {
  const t = createTask({ title: "作業の中身", status: "todo", assigneeType: "ai" }, "human");
  for (const ok of ["アーカイブする前にバックアップを取る", "Archive するファイルを選び直す"]) {
    askQuestion(t.id, "どうする?", [ok, "続ける"], AI1);
    updateTask(t.id, { status: "todo" }, AI1);
  }
  assert.throws(() => askQuestion(t.id, "どうする?", ["Archive する(重複なので)", "続ける"], AI1), /紛らわしい/);
  assert.equal(getTask(t.id)!.status, "todo");
});

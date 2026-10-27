/**
 * #364 ask_human で人間が「自分でやる」を選んだら、台帳が担当を人間に戻す。
 * AIは人間が決めた担当を変えられないので、答えても AI の一覧(委任・回答)に残り続けた
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { claimTask, createTask, getTask, updateTask } from "../lib/tasks";
import { answerQuestion, answerViaCommentWithTask, askQuestion } from "../lib/questions";
import { isTakeBackAnswer, pickAnswerTarget, takesBackWithOptions } from "../lib/answerTarget";
import { ambiguousTakeBackOption } from "../lib/tasks";
import { sessionView } from "../lib/aiView";

const AI = "ai:claude-code:haruki";

test("「自分でやる」の言い方: 括弧の補足と空白は同じに扱い、作業の語が続く物は含めない", () => {
  for (const s of ["自分でやる", "自分でやる（担当を戻す）", "自分でやる(担当を戻す)", " 自分で やる。", "自分でやる\n今週中に"]) {
    assert.equal(isTakeBackAnswer(s), true, s);
  }
  for (const s of ["自分でやる部分を分ける", "続ける", "A. 自分でやる", "自分でやらない", ""]) {
    assert.equal(isTakeBackAnswer(s), false, s);
  }
  assert.equal(takesBackWithOptions(["自分でやる", "続ける"], "自分でやる"), true);
  assert.equal(takesBackWithOptions(["自分でやる（担当を戻す）", "Archive する"], "自分でやる（担当を戻す）"), true);
  assert.equal(takesBackWithOptions(["案A", "案B"], "自分でやる"), false, "担当を聞いていない質問では戻さない");
  assert.equal(takesBackWithOptions([], "自分でやる"), true, "選択肢の無い質問に、人間がこの語で答えた");
});

test("頭に記号の付いた「自分でやる」は、質問の受付で断る", () => {
  assert.equal(ambiguousTakeBackOption("A. 自分でやる"), true);
  assert.equal(ambiguousTakeBackOption("1) 自分でやる(担当を戻す)"), true);
  assert.equal(ambiguousTakeBackOption("自分でやる"), false);
  assert.equal(ambiguousTakeBackOption("自分でやる（担当を戻す）"), false);
  assert.equal(ambiguousTakeBackOption("A. 続ける"), false);
  const t = createTask({ title: "364 受付", status: "todo", assigneeType: "ai", assigneeId: "claude-code:haruki" }, "human");
  assert.throws(() => askQuestion(t.id, "担当を戻しますか", ["A. 自分でやる", "B. 続ける"], AI), /頭の記号/);
});

test("人間が起票したAI委任で「自分でやる」を選ぶと、人間担当の Todo に戻り、AIの一覧から外れる", () => {
  const t = createTask({ title: "364 人間の委任", status: "todo", assigneeType: "ai", assigneeId: "claude-code:haruki", dueDate: "2026-10-28" }, "human");
  claimTask(t.id, AI);
  updateTask(t.id, { status: "doing" }, AI);
  // AIは人間が決めた担当を変えられない(この道を ask_human の回答で開く)
  assert.throws(() => updateTask(t.id, { assigneeType: "human" }, AI), /自分でやる/);
  const q = askQuestion(t.id, "下書きを直すか、自分でやるかを選んでください", ["自分でやる", "下書きを直してほしい", "Archive する"], AI);
  answerQuestion(q.id, "自分でやる", "human");
  const after = getTask(t.id)!;
  assert.equal(after.assigneeType, "human");
  assert.equal(after.assigneeId, null);
  assert.equal(after.status, "todo", "AIが進めていた作業中は、人間がまだ始めていないので Todo");
  assert.equal(after.claimedBy, null);
  const s = sessionView(AI).buckets;
  assert.ok(!s.delegatedTodo.some((x) => x.id === t.id), "委任の一覧に出ない");
  assert.ok(!s.inProgress.some((x) => x.id === t.id), "作業中の一覧に出ない");
  // 回答の欄には、人間担当で占有の無い物(start_session の resume=false。受け取りだけを返す)として出る
  const answered = s.answered.find((a) => a.id === t.id);
  assert.equal(answered?.task.assigneeType, "human");
  assert.equal(answered?.task.claimedBy, null);
});

test("ほかの選択肢を選んだ時は、担当を変えない", () => {
  const t = createTask({ title: "364 続ける", status: "todo", assigneeType: "ai", assigneeId: "claude-code:haruki" }, "human");
  const q = askQuestion(t.id, "どうしますか", ["自分でやる", "下書きを直してほしい"], AI);
  answerQuestion(q.id, "下書きを直してほしい", "human");
  assert.equal(getTask(t.id)!.assigneeType, "ai");
  // 担当を聞いていない質問への「自分でやる」(作業の中身の選択肢)でも変えない
  const t2 = createTask({ title: "364 中身", status: "todo", assigneeType: "ai", assigneeId: "claude-code:haruki" }, "human");
  const q2 = askQuestion(t2.id, "どちらで書きますか", ["案A", "案B"], AI);
  answerQuestion(q2.id, "自分でやる", "human");
  assert.equal(getTask(t2.id)!.assigneeType, "ai");
});

test("人間担当を手伝っていた時: 「自分でやる」で占有を外し、人間が始めた作業中はそのまま", () => {
  const t = createTask({ title: "364 手伝い", status: "todo" }, "human");
  updateTask(t.id, { status: "doing" }, "human");
  claimTask(t.id, AI);
  const q = askQuestion(t.id, "手伝いを続けますか", ["手伝いを続ける", "自分でやる"], AI);
  answerQuestion(q.id, "自分でやる", "human");
  const after = getTask(t.id)!;
  assert.equal(after.assigneeType, "human");
  assert.equal(after.status, "doing", "人間が自分で作業中にした物は、作業中のまま");
  assert.equal(after.claimedBy, null, "質問したAIの占有を戻さない");
});

test("コメント欄の「自分でやる」は、担当を聞いた質問への回答にする。重ねた質問は取り下げる", () => {
  const t = createTask({ title: "364 重ね", status: "todo", assigneeType: "ai", assigneeId: "claude-code:haruki" }, "human");
  const q1 = askQuestion(t.id, "見出しはどちらにしますか", ["案A", "案B"], AI);
  const q2 = askQuestion(t.id, "担当を戻しますか", ["自分でやる", "続ける"], AI);
  const target = pickAnswerTarget([{ id: q1.id, options: ["案A", "案B"] }, { id: q2.id, options: ["自分でやる", "続ける"] }], "自分でやる");
  assert.equal(target?.id, q2.id, "画面の予告も担当の質問を指す");
  const r = answerViaCommentWithTask(t.id, "自分でやる(担当を戻す)", "human");
  assert.equal(r?.question.id, q2.id);
  assert.equal(r?.withdrawnOthers, 1, "重ねた見出しの質問は取り下げる");
  const after = getTask(t.id)!;
  assert.equal(after.assigneeType, "human");
  assert.equal(after.status, "todo", "判断待ちのまま残さない");
  const open = getDb().all<{ n: number }>(sql`SELECT COUNT(*) AS n FROM questions WHERE task_id = ${t.id} AND answered_at IS NULL`)[0].n;
  assert.equal(open, 0);
});

test("人間担当をAIが作業中にして手伝っていた時: 「自分でやる」で Todo に戻す(人間はまだ始めていない)", () => {
  const t = createTask({ title: "364 AIが始めた手伝い", status: "todo" }, "human");
  claimTask(t.id, AI);
  updateTask(t.id, { status: "doing" }, AI);
  const q = askQuestion(t.id, "手伝いを続けますか", ["手伝いを続ける", "自分でやる"], AI);
  answerQuestion(q.id, "自分でやる", "human");
  const after = getTask(t.id)!;
  assert.equal(after.assigneeType, "human");
  assert.equal(after.status, "todo");
  assert.equal(after.claimedBy, null);
});

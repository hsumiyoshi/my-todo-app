/**
 * 15回目に QA が考えた壊し方(r15-mutants.mjs)のうち、素通りした物を塞ぐテスト。
 * 14回目に足した判定(読み落とし・引き継ぎ先・付け直し・占有の戻し)の境界と、履歴の走査の上限を固定する
 */
import "./setup";
import { reportAndApprove, reportWithOpenNext } from "./reports";
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog, tasks } from "../lib/schema";
import {
  addComment, claimTask, completeTask, createTask, deleteTask, getTask, releaseStaleAssignments, reviewTask,
  revertStatus, updateTask, ValidationError,
} from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";

const AI1 = "ai:claude-code:alpha";
const AI2 = "ai:claude-code:beta";
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const backdate = (id: string, f: Record<string, unknown>) => getDb().update(tasks).set(f).where(eq(tasks.id, id)).run();
const successors = (id: string) => getDb().select().from(tasks).where(eq(tasks.recurFrom, id)).all();
/** 人間の指示(種類なしのコメント)。順序が決まるよう、時刻を少しずつ進める */
let tick = 0;
const humanSays = (id: string, text: string) =>
  getDb()
    .insert(activityLog)
    .values({ taskId: id, actor: "human", action: "comment", detail: JSON.stringify({ text }), createdAt: new Date(Date.now() + ++tick * 10).toISOString() })
    .run();
/** 記録の時刻を確実に進める(同じミリ秒だと順序が決まらない) */
const pause = (ms: number) => { const until = Date.now() + ms; while (Date.now() < until) { /* 待つ */ } };
const throwsWith = (fn: () => unknown, re: RegExp) =>
  assert.throws(fn, (e: unknown) => e instanceof ValidationError && re.test(e.message));

test("R15-1 読み落とし: 着手の後の人間の指示が6件以上あっても、返していない物はすべて返す", () => {
  const t = createTask({ title: "委任", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  const texts = ["指示1", "指示2", "指示3", "指示4", "指示5", "指示6", "指示7"];
  for (const x of texts) humanSays(t.id, x);
  const r = completeTask(t.id, "やった", AI1);
  assert.equal(r?.unreadHumanComment, texts.join("\n"));
});

test("R15-2 読み落とし: 占有が切れた後に他のAIが書いた補足は、自分の返事に数えない", () => {
  const t = createTask({ title: "委任", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  pause(3);
  getDb().insert(activityLog).values({ taskId: t.id, actor: "human", action: "comment", detail: JSON.stringify({ text: "ここも直して" }), createdAt: new Date().toISOString() }).run();
  pause(3);
  // 24時間経って占有が切れた(戻す前)ので、他のセッションもコメントできる。この補足は指示より後に書かれた
  backdate(t.id, { claimedAt: ago(25) });
  addComment(t.id, "横から補足: ログも見た", AI2);
  const r = completeTask(t.id, "やった", AI1);
  assert.equal(r?.unreadHumanComment, "ここも直して");
});

test("R15-3 付け直し: 途中の回を消したら、完了済みの次回分も前の回へ付け直す(その先の回の起票者が人間のまま)", () => {
  const a = createTask({ title: "人間の日課", status: "todo", assigneeType: "ai", recur: "day", acceptance: "ok" }, "human");
  updateTask(a.id, { status: "doing" }, AI1);
  reportAndApprove(a.id, AI1, "1");
  const [b] = successors(a.id);
  updateTask(b.id, { status: "todo" }, "human");
  updateTask(b.id, { status: "doing" }, AI1);
  reportAndApprove(b.id, AI1, "2");
  const [c] = successors(b.id);
  updateTask(c.id, { status: "todo" }, "human");
  updateTask(c.id, { status: "doing" }, AI1);
  reportAndApprove(c.id, AI1, "3");
  const [d] = successors(c.id);
  // 2回目(B)を消す。3回目(C、完了済み)も A へ付け直し、4回目(D)は人間の日課のまま
  deleteTask(b.id, "human");
  assert.equal(getTask(c.id)?.recurFrom, a.id);
  throwsWith(() => updateTask(d.id, { title: "AIが題名を変える" }, AI1), /人間が書いたタイトル/);
  // 4回目の完了も、人間が「完了にする」を選ぶまで報告として残る(#268 で自動承認をやめた)
  updateTask(d.id, { status: "todo" }, "human");
  updateTask(d.id, { status: "doing" }, AI1);
  assert.equal(completeTask(d.id, "4", AI1)?.task.reviewedAt, null);
});

test("R15-4 次回分の二重生成: 次回分が完了済みでも、前の回を取り消して完了し直した時に次回分をもう1本作らない", () => {
  const a = createTask({ title: "日課", status: "todo", assigneeType: "ai", recur: "day" }, "human");
  updateTask(a.id, { status: "doing" }, AI1);
  reportAndApprove(a.id, AI1, "1");
  const [b] = successors(a.id);
  updateTask(b.id, { status: "todo" }, "human");
  updateTask(b.id, { status: "doing" }, AI1);
  reportAndApprove(b.id, AI1, "2");
  // A の完了を取り消す(B は触られているので残る)
  // 完了を手で開き直す(取り消しのトーストは報告待ちへ戻すので、状態を選んで戻す。#459)
  updateTask(a.id, { status: "todo" }, "human");
  updateTask(a.id, { status: "doing" }, AI1);
  reportAndApprove(a.id, AI1, "1をやり直し");
  assert.equal(successors(a.id).length, 1);
  assert.equal(successors(a.id)[0].id, b.id);
});

test("R15-5 引き継いだ差し戻し: 先送り中の作業中の次回分も今日に寄せる(欄に出ないまま残さない)", () => {
  const a = createTask({ title: "日課", status: "todo", assigneeType: "ai", recur: "day" }, "human");
  updateTask(a.id, { status: "doing" }, AI1);
  reportWithOpenNext(a.id, AI1, "1");
  const [b] = successors(a.id);
  assert.ok(b.scheduledDate && b.scheduledDate > new Date().toLocaleDateString("sv-SE"));
  updateTask(b.id, { status: "doing" }, "human"); // 予定日は未来のまま作業中へ
  reviewTask(a.id, "reject", "やり直し", "human");
  assert.equal(getTask(b.id)?.status, "doing");
  assert.equal(getTask(b.id)?.scheduledDate, new Date().toLocaleDateString("sv-SE"));
});

test("R15-6 回答後の占有: 質問した時の占有が24時間を過ぎていても、質問者の占有として戻す", () => {
  const t = createTask({ title: "人間の作業", status: "todo" }, "human");
  updateTask(t.id, { status: "doing" }, "human");
  claimTask(t.id, AI1);
  backdate(t.id, { claimedAt: ago(25) });
  const q = askQuestion(t.id, "?", undefined, AI1);
  answerQuestion(q.id, "a", "human");
  const after = getTask(t.id)!;
  assert.equal(after.status, "doing");
  assert.equal(after.claimedBy, AI1);
});

test("R15-7 回答後の占有: 質問中に担当がAIへ変わった物は、回答で占有を戻さない(AI担当の作業中は占有なしで共有プールに出る)", () => {
  const t = createTask({ title: "人間の作業", status: "todo" }, "human");
  updateTask(t.id, { status: "doing" }, "human");
  claimTask(t.id, AI1);
  const q = askQuestion(t.id, "?", undefined, AI1);
  updateTask(t.id, { assigneeType: "ai" }, "human");
  answerQuestion(q.id, "a", "human");
  const after = getTask(t.id)!;
  assert.equal(after.status, "doing");
  assert.equal(after.assigneeType, "ai");
  assert.equal(after.claimedBy, null);
});

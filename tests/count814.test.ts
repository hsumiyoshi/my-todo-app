/**
 * #814 の B: 返事を待つ人間のコメントを、1件の時も全部(comments)と件数(commentCount)で渡す。
 * 事業AI の見張りと受信箱が comment(最後の1件)だけを出していて、#799 で前の2件を読み落とした
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { addComment, createTask, listNeedsResponse, updateTask } from "../lib/tasks";
import { sessionView } from "../lib/aiView";

const AI = "ai:claude-code:app-dev";
const needs = (id: string) => listNeedsResponse().find((n) => n.task.id === id);
const viewNeeds = (id: string) => sessionView(AI).buckets.needsResponse.find((i) => i.id === id)?.detail;

test("B: 1件だけの時も comments に入れ、件数は1", () => {
  const t = createTask({ title: "C814 1件", status: "todo", assigneeType: "ai", assigneeId: "claude-code:app-dev" }, "human");
  addComment(t.id, "これは?", "human");
  const n = needs(t.id)!;
  assert.deepEqual(n.comments, ["これは?"]);
  assert.equal(n.commentCount, 1);
  assert.equal(n.comment, "これは?");
});

test("B: 3件続けて書いた時は、全部と件数3。AI に渡す欄にも入る", () => {
  const t = createTask({ title: "C814 3件", status: "todo", assigneeType: "ai", assigneeId: "claude-code:app-dev" }, "human");
  for (const c of ["一つ目", "二つ目", "三つ目"]) addComment(t.id, c, "human");
  assert.deepEqual(needs(t.id)!.comments, ["一つ目", "二つ目", "三つ目"]);
  assert.equal(needs(t.id)!.commentCount, 3);
  const d = viewNeeds(t.id)!;
  assert.deepEqual(d.comments, ["一つ目", "二つ目", "三つ目"]);
  assert.equal(d.commentCount, 3);
});

test("B: AI が返した後のコメントだけを数える", () => {
  const t = createTask({ title: "C814 返した後", status: "todo", assigneeType: "ai", assigneeId: "claude-code:app-dev" }, "human");
  addComment(t.id, "前の指示", "human");
  addComment(t.id, "返しました", AI);
  addComment(t.id, "次の指示", "human");
  assert.deepEqual(needs(t.id)!.comments, ["次の指示"]);
  assert.equal(needs(t.id)!.commentCount, 1);
});

test("B: 作業中の人間の指示も、件数を付ける(1件でも)", () => {
  const t = createTask({ title: "C814 作業中", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI);
  addComment(t.id, "途中の指示", "human");
  const d = sessionView(AI).buckets.inProgress.find((i) => i.id === t.id)?.detail;
  assert.equal(d?.humanComment, "途中の指示");
  assert.equal(d?.humanCommentCount, 1);
  addComment(t.id, "もう一つ", "human");
  assert.equal(sessionView(AI).buckets.inProgress.find((i) => i.id === t.id)?.detail?.humanCommentCount, 2);
});

// ---- #814 の C: 作業用の子のセッション ----

import { aiDisplayName } from "../lib/aiName";
import { claimTask, workerClaims } from "../lib/tasks";
import { aiFeedColumn } from "../lib/aiFeed";

test("C: 子のセッション(親の名前-札)は、親の呼び名に札を添えて出す", () => {
  const aliases = { "claude-code:haruki": "事業AI", "claude-code:app-dev": "開発AI" };
  assert.equal(aiDisplayName("claude-code:haruki-work", aliases), "事業AI(work)");
  assert.equal(aiDisplayName("claude-code:haruki", aliases), "事業AI", "親はそのまま");
  assert.equal(aiDisplayName("claude-code:app-dev", aliases), "開発AI", "呼び名のある名前を、別の親の子と取り違えない");
  assert.equal(aiDisplayName("claude-code:harukiwork", aliases), "AI harukiwork", "「-」で区切らない名前は子にしない");
  assert.equal(aiDisplayName("claude-code:haruki-", aliases), "AI haruki-", "札の無い名前は子にしない");
});

test("C: 受付の start_session に、子が着手中のタスクを出す(ほかの AI の物と、子の名前でない物は出さない)", () => {
  const parent = "ai:claude-code:c814boss";
  const mine = createTask({ title: "C814 長い作業", status: "todo", assigneeType: "ai", assigneeId: "claude-code:c814boss" }, "human");
  const other = createTask({ title: "C814 ほかの作業", status: "todo", assigneeType: "ai" }, "human");
  const lookalike = createTask({ title: "C814 似た名前", status: "todo", assigneeType: "ai" }, "human");
  assert.ok(claimTask(mine.id, "ai:claude-code:c814boss-work").ok, "子は親の名指しのタスクを取れる");
  assert.ok(claimTask(other.id, "ai:claude-code:someone-work").ok);
  assert.ok(claimTask(lookalike.id, "ai:claude-code:c814bosswork").ok);
  assert.deepEqual(
    workerClaims(parent).map((w) => [w.title, w.claimedBy]),
    [["C814 長い作業", "ai:claude-code:c814boss-work"]]
  );
  assert.deepEqual(workerClaims("human"), [], "人間には無い");
  updateTask(mine.id, { status: "done" }, "human");
  assert.deepEqual(workerClaims(parent), [], "済んだ物は出さない");
});

// ---- #814 の D: 返事の遅れを、外から見る ----

test("D: AI の列に、人間のコメントへの返事待ちの件数と、いちばん古い物の時刻を出す", async () => {
  const dev = "claude-code:d814dev";
  const t = createTask({ title: "D814 返事待ち", status: "todo", assigneeType: "ai", assigneeId: dev }, "human");
  updateTask(t.id, { status: "doing" }, `ai:${dev}`);
  addComment(t.id, "受け取りました", `ai:${dev}`);
  assert.equal(aiFeedColumn(dev, "試しAI").waiting, null, "人間が書いていなければ無い");
  addComment(t.id, "一つ目の指示", "human");
  await new Promise((r) => setTimeout(r, 5));
  addComment(t.id, "二つ目の指示", "human");
  const w = aiFeedColumn(dev, "試しAI").waiting;
  assert.equal(w?.count, 1, "1つのタスクは1件に数える");
  const first = aiFeedColumn(dev, "試しAI").threads.find((x) => x.task.id === t.id)!.messages.find((m) => m.text === "一つ目の指示")!;
  assert.equal(w?.since, first.at, "いちばん古い指示の時刻から数える");
  addComment(t.id, "返しました", `ai:${dev}`);
  assert.equal(aiFeedColumn(dev, "試しAI").waiting, null, "返したら消える");
});

/**
 * #1665: 担当が作業用の子(「受付の名前-札」。#814 の C)のタスクに、差し戻し・人のコメント・回答が付いたら、受付の親にも届ける。
 * 子は報告すると終わる事が多い。子が自分あてに作った #1621 の差し戻しが、共有プールへ戻る24時間後まで、だれの欄にも出なかった
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { addComment, claimTask, completeTask, createTask, reviewTask, updateTask } from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { sessionView } from "../lib/aiView";

const PARENT = "ai:claude-code:c1665";
const CHILD = "ai:claude-code:c1665-news";
const SIBLING = "ai:claude-code:c1665-w2";
const OTHER = "ai:claude-code:c1665other";
type Bucket = "inProgress" | "rejected" | "answered" | "needsResponse" | "delegatedTodo" | "stale";
const at = (me: string, id: string) =>
  (Object.entries(sessionView(me as never).buckets) as [Bucket, { id: string }[]][]).filter(([, list]) => list.some((v) => v.id === id)).map(([k]) => k);

/** 子が、担当を自分にして作る(#1621 の形) */
const ownedByChild = (title: string, extra: Record<string, unknown> = {}) =>
  createTask({ title, status: "todo", assigneeType: "ai", assigneeId: "claude-code:c1665-news", ...extra }, CHILD);
function reportedAndRejected(title: string) {
  const t = ownedByChild(title);
  claimTask(t.id, CHILD);
  completeTask(t.id, "表にまとめた", CHILD);
  reviewTask(t.id, "reject", "表がよく分からない", "human");
  return t;
}

test("子が自分あてに作った物の差し戻しは、その時から受付の親にも出る(#1665)", () => {
  const t = reportedAndRejected("C1665 差し戻し");
  assert.deepEqual(at(PARENT, t.id), ["rejected"]);
  assert.deepEqual(at(CHILD, t.id), ["rejected"]);
  // 兄弟の子・名前が前で重なるだけの別のAIには出さない
  assert.deepEqual(at(SIBLING, t.id), []);
  assert.deepEqual(at(OTHER, t.id), []);
  const hit = sessionView(PARENT as never).buckets.rejected.find((v) => v.id === t.id)!;
  assert.equal(hit.detail?.reason, "表がよく分からない");
  assert.equal(hit.detail?.reportedBy, CHILD);
});

test("親の物の差し戻しは、子には出ない(親から子へは広げない)", () => {
  const t = createTask({ title: "C1665 親の物", status: "todo", assigneeType: "ai", assigneeId: "claude-code:c1665" }, "human");
  claimTask(t.id, PARENT);
  completeTask(t.id, "やった", PARENT);
  reviewTask(t.id, "reject", "違う", "human");
  assert.deepEqual(at(PARENT, t.id), ["rejected"]);
  assert.deepEqual(at(CHILD, t.id), []);
});

test("名前が前で重なるだけの別のAIの物は、受付の親に出さない", () => {
  const t = createTask({ title: "C1665 別のAI", status: "todo", assigneeType: "ai", assigneeId: "claude-code:c1665other" }, OTHER);
  claimTask(t.id, OTHER);
  completeTask(t.id, "やった", OTHER);
  reviewTask(t.id, "reject", "違う", "human");
  assert.deepEqual(at(OTHER, t.id), ["rejected"]);
  assert.deepEqual(at(PARENT, t.id), []);
});

test("子の名指しの物への人のコメントは、受付の親にも出る。先に返した方で消える", () => {
  const t = ownedByChild("C1665 コメント");
  addComment(t.id, "いつできる?", "human");
  assert.deepEqual(at(PARENT, t.id), ["needsResponse"]);
  assert.deepEqual(at(CHILD, t.id), ["needsResponse"]);
  assert.deepEqual(at(SIBLING, t.id), []);
  assert.deepEqual(at(OTHER, t.id), []);
  addComment(t.id, "きょう中です", PARENT);
  assert.deepEqual(at(PARENT, t.id), []);
  // 子には、ふつうの委任として残る
  assert.deepEqual(at(CHILD, t.id), ["delegatedTodo"]);
});

test("まだ誰も何も書いていない子の委任は、受付の親に出さない(子がこれから始める)", () => {
  const t = ownedByChild("C1665 これから");
  assert.deepEqual(at(PARENT, t.id), []);
  assert.deepEqual(at(CHILD, t.id), ["delegatedTodo"]);
});

test("子が作業中の間は、受付の親に出さない。受付が引き取ったら、子に出さない", () => {
  const t = reportedAndRejected("C1665 二重着手");
  updateTask(t.id, { status: "doing" }, CHILD);
  assert.deepEqual(at(PARENT, t.id), []);
  assert.deepEqual(at(CHILD, t.id), ["inProgress"]);
  const u = reportedAndRejected("C1665 引き取り");
  updateTask(u.id, { status: "doing" }, PARENT);
  assert.deepEqual(at(PARENT, u.id), ["inProgress"]);
  assert.deepEqual(at(CHILD, u.id), []);
  completeTask(u.id, "書き直した", PARENT);
  assert.deepEqual(at(PARENT, u.id), []);
  assert.deepEqual(at(CHILD, u.id), []);
});

test("子の質問への回答も、受付の親に出る。受付が引き取って報告したら、どちらからも消える", () => {
  const t = ownedByChild("C1665 回答");
  const q = askQuestion(t.id, "どちらにする?", ["A", "B"], CHILD);
  answerQuestion(q.id, "A", "human");
  assert.deepEqual(at(PARENT, t.id), ["answered"]);
  assert.deepEqual(at(CHILD, t.id), ["answered"]);
  assert.deepEqual(at(SIBLING, t.id), []);
  assert.deepEqual(at(OTHER, t.id), []);
  updateTask(t.id, { status: "doing" }, PARENT);
  assert.deepEqual(at(CHILD, t.id), []);
  completeTask(t.id, "A で作った", PARENT);
  assert.deepEqual(at(PARENT, t.id), []);
  assert.deepEqual(at(CHILD, t.id), []);
});

test("受付の親は、子の名指しの物を引き取って、人間に質問できる", () => {
  const t = reportedAndRejected("C1665 親の質問");
  assert.throws(() => askQuestion(t.id, "?", undefined, OTHER), /名指し/);
  assert.throws(() => askQuestion(t.id, "?", undefined, SIBLING), /名指し/);
  const q = askQuestion(t.id, "表をやめて文にする?", ["文にする", "表のまま"], PARENT);
  assert.ok(q.id);
});

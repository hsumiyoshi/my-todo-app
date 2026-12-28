/**
 * #1016: 完了したタスクを、同じタスクのまま AI に頼み直す。
 * 人間は「完了のタスクにコメントして AI に再度投げたい時、担当を付け替えるのか、状態を戻すのか」と迷った。
 * AI は完了したタスクを読まないので、コメントも担当の付け替えも届かなかった。
 * 「頼み直す」のボタンは、「AI に送る」にまとめて外した(#1792。tests/send1792.test.ts)。
 * ここでは、人間が担当と状態を手で直した時に、書いた文が届く事を見る
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { addComment, completeTask, createTask, reviewTask, updateTask } from "../lib/tasks";
import { sessionView } from "../lib/aiView";

const ME = "claude-code:a1016";
const AI = `ai:${ME}` as const;
const where = (id: string, me: Parameters<typeof sessionView>[0] = AI) => {
  const b = sessionView(me).buckets as unknown as Record<string, { id: string; detail?: Record<string, unknown> }[]>;
  for (const [k, v] of Object.entries(b)) {
    const hit = v.find((x) => x.id === id);
    if (hit) return { bucket: k, detail: hit.detail ?? {} };
  }
  return { bucket: "none", detail: {} };
};
/** AI が報告し、人間が「完了にする」を選んだタスク */
function approved(title: string) {
  const t = createTask({ title, status: "todo", assigneeType: "ai", assigneeId: ME }, "human");
  updateTask(t.id, { status: "doing" }, AI);
  completeTask(t.id, "何の話か: テスト。あなたの分は、ありません", AI);
  reviewTask(t.id, "approve", undefined, "human");
  return t;
}

test("手で戻した後: AI の報告を完了にしたタスクは、書いた文が AI の返信待ちに届き、着手できる", () => {
  const t = approved("A1016 報告を完了にした物");
  addComment(t.id, "見出しの色も直してほしい", "human");
  assert.equal(where(t.id).bucket, "none", "完了のままでは届かない");
  // 人間が担当の欄と状態の欄を直す(担当を AI に・Todo へ)
  const after = updateTask(t.id, { assigneeType: "ai", assigneeId: ME, status: "todo" }, "human")!;
  assert.equal(after.status, "todo");
  assert.equal(after.completedAt, null, "完了の記録は外れる");
  const seen = where(t.id);
  assert.equal(seen.bucket, "needsResponse");
  assert.deepEqual(seen.detail.comments, ["見出しの色も直してほしい"]);
  assert.equal(seen.detail.canStart, true);
});

test("手で戻した後: 人間が自分で完了にしたタスクも、選んだ AI に届く", () => {
  const t = createTask({ title: "A1016 自分で終えた物", status: "todo" }, "human");
  updateTask(t.id, { status: "done" }, "human");
  addComment(t.id, "続きの調べ物を頼みたい", "human");
  assert.equal(where(t.id).bucket, "none");
  updateTask(t.id, { assigneeType: "ai", assigneeId: ME, status: "todo" }, "human");
  assert.equal(where(t.id).bucket, "needsResponse");
  assert.equal(where(t.id, "ai:claude-code:other1016").bucket, "none", "選ばなかった AI には出ない");
});

test("取り消す: 完了と担当を元に戻すと、AI の欄から消える", () => {
  const t = approved("A1016 取り消す物");
  addComment(t.id, "やっぱり要らない", "human");
  updateTask(t.id, { assigneeType: "ai", assigneeId: ME, status: "todo" }, "human");
  assert.equal(where(t.id).bucket, "needsResponse");
  const back = updateTask(t.id, { assigneeType: "ai", assigneeId: ME, status: "done" }, "human")!;
  assert.equal(back.status, "done");
  assert.equal(where(t.id).bucket, "none");
});

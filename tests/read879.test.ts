/**
 * #879: AI が人間のコメントを読まずに別の件を書くと、そのコメントが返事に数えられ、未応答の欄から消えた(#868)。
 * MCP の add_comment は、最後に読んだ後に届いた人間のコメントがあれば断り、そのコメントを見せる(requireRead)
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { addComment, claimTask, createTask } from "../lib/tasks";
import { sessionView } from "../lib/aiView";
import { lastRead, markRead, unreadHumanComments } from "../lib/aiReads";
import { raiseAlert } from "../lib/urgent";

const AI = "ai:claude-code:r879";
const OTHER = "ai:claude-code:r879b";
const later = (ms = 5) => {
  const end = Date.now() + ms;
  while (Date.now() < end);
};
const task = (title: string) => createTask({ title, status: "todo", assigneeType: "ai", assigneeId: "claude-code:r879" }, "human");
const write = (id: string, text: string, actor = AI) => addComment(id, text, actor as never, undefined, { requireRead: true });
const needs = (id: string) => sessionView(AI as never).buckets.needsResponse.some((v) => v.id === id);

test("読まずに書くと断り、届いたコメントを見せる。見せた後の書き直しは通り、返事に数える", () => {
  const t = task("R879 今日の一枚");
  write(t.id, "受け取りました");
  later();
  addComment(t.id, "今日の一枚は毎日作るように戻して", "human");
  later();
  assert.throws(() => write(t.id, "予約を止める件です"), (e: Error) => /コメントは書いていません/.test(e.message) && e.message.includes("今日の一枚は毎日作るように戻して"));
  assert.ok(needs(t.id), "断った間は、未応答に残る");
  assert.equal(write(t.id, "毎日に戻します。予約を止める件は別に聞きます"), true, "見せた後は通る");
  assert.ok(!needs(t.id), "答えたので、未応答から外れる");
});

test("読んだ後なら通る。読んだ後に届いた物だけを数える", () => {
  const t = task("R879 読んだ後");
  addComment(t.id, "一つ目", "human");
  later();
  markRead([t.id], AI);
  later();
  assert.deepEqual(unreadHumanComments(t.id, AI), []);
  addComment(t.id, "二つ目", "human");
  assert.deepEqual(
    unreadHumanComments(t.id, AI).map((c) => c.text),
    ["二つ目"]
  );
  assert.throws(() => write(t.id, "別の件"), /二つ目/);
  assert.equal(write(t.id, "二つ目に答えます"), true);
});

test("自分が最後に書いた後の物だけ。急ぎの知らせ(記録)は、自分が書いた事に数えない", () => {
  const t = task("R879 自分の発言");
  addComment(t.id, "質問です", "human");
  later();
  addComment(t.id, "答えました", AI as never);
  later();
  assert.deepEqual(unreadHumanComments(t.id, AI), [], "自分が後に書いていれば、読んだ物とする");
  addComment(t.id, "追加の質問", "human");
  later();
  raiseAlert(t.id, "急ぎの知らせ", AI as never);
  assert.deepEqual(
    unreadHumanComments(t.id, AI).map((c) => c.text),
    ["追加の質問"],
    "知らせは返事ではないので、まだ読んでいない"
  );
});

test("回答・差し戻しは数えない(それぞれの欄で届く)。人間の記録の書き込みも数えない", () => {
  const t = task("R879 種類");
  write(t.id, "はじめ");
  later();
  addComment(t.id, "回答", "human", "answer");
  addComment(t.id, "差し戻し", "human", "reject");
  addComment(t.id, "記録", "human", "note");
  assert.deepEqual(unreadHumanComments(t.id, AI), []);
  assert.equal(write(t.id, "続けます"), true);
});

test("決まりは MCP の add_comment だけ。ほかの経路(画面・REST)と、ほかのAIの占有中の申し送りは断らない", () => {
  const t = task("R879 経路");
  addComment(t.id, "人のコメント", "human");
  later();
  assert.equal(addComment(t.id, "REST から", AI as never), true, "requireRead を渡さなければ今までどおり");
  const held = task("R879 申し送り");
  claimTask(held.id, OTHER as never);
  addComment(held.id, "占有中に人が書いた", "human");
  later();
  assert.equal(write(held.id, "占有しているAIへの申し送り"), true, "申し送りは返事に数えないので、断らない");
});

test("読んだ時刻は戻らない。AI だけを記録する", () => {
  const t = task("R879 時刻");
  markRead([t.id], AI, new Date("2031-01-02T00:00:00Z"));
  markRead([t.id], AI, new Date("2031-01-01T00:00:00Z"));
  assert.equal(lastRead(t.id, AI), "2031-01-02T00:00:00.000Z");
  markRead([t.id], "human");
  assert.equal(lastRead(t.id, "human"), null);
});

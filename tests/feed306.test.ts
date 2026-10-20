/**
 * #306: 「自分で続ける」で引き取った報告が、AI画面の「AIの番」に出ていた。
 * 人間の担当で開いている物は「自分で続ける」にたたむ。AIが占有して手伝っている間は、AIの番のまま
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { addComment, claimTask, completeTask, createTask, reviewTask, updateTask } from "../lib/tasks";
import { aiFeedColumn } from "../lib/aiFeed";

const PRIV = "claude-code:private";
const AI = `ai:${PRIV}`;
const phaseOf = (id: string) => aiFeedColumn(PRIV, "プライベートAI").threads.find((x) => x.task.id === id)?.phase;

test("自分で続けると「自分で続ける」に移り、取り消すと報告(あなたの番)に戻る", () => {
  const t = createTask({ title: "R306 書類を調べ、要るなら取る", status: "todo", assigneeType: "ai", assigneeId: PRIV }, "human");
  updateTask(t.id, { status: "doing" }, AI);
  // 人間がやりとりした物だけがAI画面に出る(本番の #306 も、人間の返信があった)
  addComment(t.id, "住民票も要るか見て", "human");
  completeTask(t.id, "住民票が要る。残り(あなたの分): 住民票を取る", AI);
  assert.equal(phaseOf(t.id), "review");
  reviewTask(t.id, "takeover", undefined, "human");
  assert.equal(phaseOf(t.id), "yours", "AIの番に出さない");
  reviewTask(t.id, "undo", undefined, "human");
  assert.equal(phaseOf(t.id), "review");
});

test("人間の担当でも、AIが占有して手伝っている間はAIの番。手を引けば「自分で続ける」", () => {
  const t = createTask({ title: "R306 人の作業を手伝う", status: "todo", assigneeType: "human" }, "human");
  updateTask(t.id, { assigneeType: "ai", assigneeId: PRIV }, "human");
  updateTask(t.id, { assigneeType: "human", assigneeId: "" }, "human");
  addComment(t.id, "手伝って", "human");
  claimTask(t.id, AI);
  addComment(t.id, "受け取りました", AI);
  assert.equal(phaseOf(t.id), "ai");
  updateTask(t.id, { status: "todo" }, AI);
  assert.equal(phaseOf(t.id), "yours");
});

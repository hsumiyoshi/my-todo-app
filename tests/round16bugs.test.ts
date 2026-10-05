/**
 * 16回目のQAで見つけたバグを固定するテスト。直す前のコード(401b181)では失敗した。
 * 回答で戻した占有・重ねた質問の Archive・人間の完了の取り消し・受け取り済みの回答・コメントでの Archive
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { addComment, claimTask, completeTask, createTask, getTask, revertStatus, reviewTask, silentHumanTurn, updateTask } from "../lib/tasks";
import { answerQuestion, askQuestion, answerViaComment } from "../lib/questions";
import { sessionView } from "../lib/aiView";

const AI1 = "ai:claude-code:alpha";
const bucketOf = (me: string, id: string) => {
  const b = sessionView(me).buckets;
  for (const k of Object.keys(b) as (keyof typeof b)[]) if (b[k].some((v) => v.id === id)) return k;
  return null;
};

test("B16-1 人間の Todo を claim して質問したAIに、回答が届く(戻した占有を「回答後の claim」に数えない)", () => {
  const t = createTask({ title: "人間の Todo を手伝う", status: "todo" }, "human");
  claimTask(t.id, AI1);
  answerQuestion(askQuestion(t.id, "AかB?", ["A", "B"], AI1).id, "A", "human");
  assert.equal(getTask(t.id)?.claimedBy, AI1, "占有は戻る(15回目の仕様)");
  assert.equal(bucketOf(AI1, t.id), "answered", "回答がどの欄にも出ない");
});

// 16回目の直しでは、1問目に「Archive する」と答えた時点で片付け、残りの質問は取り下げる(回答を捨てない)
test("B16-2 2問重ねた質問の1問目に「Archive する」と答えたら、その時点で片付ける(回答を捨てない)", () => {
  const t = createTask({ title: "不要かもしれない委任", status: "todo", assigneeType: "ai" }, "human");
  const q1 = askQuestion(t.id, "片付けてよい?", ["Archive する", "続ける"], AI1);
  askQuestion(t.id, "続けるなら範囲は?", ["A", "B"], AI1);
  answerQuestion(q1.id, "Archive する", "human");
  assert.equal(getTask(t.id)?.status, "archived");
});

test("B16-3 人間が自分で完了して取り消した物に、過去にAIの報告があるだけで「AIの完了を取り消した」印を付けない", () => {
  const t = createTask({ title: "差し戻し後に人間が完了", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  completeTask(t.id, "やった", AI1);
  reviewTask(t.id, "reject", "だめ", "human");
  updateTask(t.id, { status: "done" }, "human");
  revertStatus(t.id, "human", "done");
  assert.equal(silentHumanTurn(t.id).completionReverted, undefined);
});

test("B16-4 前の回答に沿って再開した後の新しい回答に、前の回答を重ねて添えない", () => {
  const t = createTask({ title: "2周目の質問", status: "todo", assigneeType: "ai" }, "human");
  answerQuestion(askQuestion(t.id, "1問目", undefined, AI1).id, "答え1", "human");
  updateTask(t.id, { status: "doing" }, AI1); // 回答に沿って再開(コメントは書かない)
  answerQuestion(askQuestion(t.id, "2問目", undefined, AI1).id, "答え2", "human");
  const d = sessionView(AI1).buckets.answered.find((i) => i.id === t.id)?.detail;
  assert.equal(d?.answers, undefined, `前の周の回答まで重ねている: ${JSON.stringify(d?.answers)}`);
});

test("B16-5 判断待ちへのコメントで「Archive する」に理由を添えて答えても、選択肢を選んだ時と同じに片付ける", () => {
  const t = createTask({ title: "理由つきで片付け", status: "todo", assigneeType: "ai" }, "human");
  askQuestion(t.id, "片付けてよい?", ["Archive する", "続ける"], AI1);
  answerViaComment(t.id, "Archive する\n理由: もう不要になった", "human");
  assert.equal(getTask(t.id)?.status, "archived");
});

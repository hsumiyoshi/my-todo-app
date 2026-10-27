/**
 * 23回目のレビュー対応のテスト。
 * 手放した作業の返事を区切りにしない読み落としの判定と、書き足しで回答が消えない作業中の欄を固定する
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog, tasks as tasksT } from "../lib/schema";
import { addComment, claimTask, completeTask, createTask, updateTask } from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { sessionView } from "../lib/aiView";

const AI1 = "ai:claude-code:r23a";
const AI2 = "ai:claude-code:r23b";
const spreadLogs = (id: string, base = Date.now() - 60_000) => {
  const logs = getDb().select().from(activityLog).where(eq(activityLog.taskId, id)).all();
  logs.sort((a, b) => a.id - b.id).forEach((l, i) =>
    getDb().update(activityLog).set({ createdAt: new Date(base + i * 10).toISOString() }).where(eq(activityLog.id, l.id)).run()
  );
};
const daily = (title: string) => createTask({ title, status: "todo", assigneeType: "ai", recur: "day", acceptance: "出力がある" }, "human");
const inProgressOf = (me: string, id: string) => sessionView(me).buckets.inProgress.find((i) => i.id === id);

test("受け取りだけ返して手放した指示は、引き継いだ側に出し、返すまで読み落としに数える", () => {
  const t = daily("受け取りだけ返した日課");
  updateTask(t.id, { status: "doing" }, AI1);
  addComment(t.id, "今日は返品分を差し引いて", "human");
  addComment(t.id, "了解しました", AI1);
  updateTask(t.id, { status: "todo" }, AI1);
  spreadLogs(t.id);
  updateTask(t.id, { status: "doing" }, AI2);
  assert.deepEqual(inProgressOf(AI2, t.id)?.detail?.earlierInstructions, ["今日は返品分を差し引いて"]);
  const res = completeTask(t.id, "やった", AI2)!;
  assert.equal(res.unreadHumanComment, "今日は返品分を差し引いて");
});

test("引き継いだ側が指示に返してから完了すれば、読み落としに数えない", () => {
  const t = daily("引き継いで返した日課");
  updateTask(t.id, { status: "doing" }, AI1);
  addComment(t.id, "今日は返品分を差し引いて", "human");
  addComment(t.id, "了解しました", AI1);
  updateTask(t.id, { status: "todo" }, AI1);
  updateTask(t.id, { status: "doing" }, AI2);
  addComment(t.id, "返品分を差し引きました", AI2);
  spreadLogs(t.id);
  assert.equal(completeTask(t.id, "やった", AI2)!.unreadHumanComment, undefined);
});

test("手放していない作業の返事は、今まで通り区切りにする(返した指示を読み落としに数えない)", () => {
  const t = daily("返して続けた日課");
  updateTask(t.id, { status: "doing" }, AI1);
  addComment(t.id, "今日は返品分を差し引いて", "human");
  addComment(t.id, "了解しました", AI1);
  spreadLogs(t.id);
  const res = completeTask(t.id, "やった", AI1)!;
  assert.equal(res.unreadHumanComment, undefined);
});

test("「自分でやる」の後に一言書き足しても、回答と一言を質問したAIに届ける", () => {
  const t = createTask({ title: "人間の作業の手伝い", status: "todo" }, "human");
  updateTask(t.id, { status: "doing" }, "human");
  claimTask(t.id, AI1);
  const q = askQuestion(t.id, "手伝いを続けますか?", ["手伝いを続ける", "自分でやる"], AI1);
  answerQuestion(q.id, "自分でやる", "human");
  addComment(t.id, "ありがとう、あとはこちらで", "human");
  spreadLogs(t.id);
  // #364 から「自分でやる」は台帳が占有を外すので、作業中の欄でなく回答の欄に出る(受け取りだけを返す)
  assert.equal(inProgressOf(AI1, t.id), undefined, "作業中の欄には出ない");
  const it = sessionView(AI1).buckets.answered.find((i) => i.id === t.id);
  assert.ok(it, "回答の欄に出る");
  assert.match(String(it?.detail?.answer), /自分でやる/);
  assert.equal(it?.detail?.followUp, "ありがとう、あとはこちらで");
  assert.equal(it?.task.claimedBy, null);
});

test("占有が切れた前のセッションの自動の占有(発言なし)は、引き継いだ側の読み落としの起点にしない", () => {
  const t = createTask({ title: "切れた占有", status: "todo", assigneeType: "ai" }, "human");
  addComment(t.id, "出力はCSVにして", "human");
  // 前のセッションは claim_task を使わず作業中にし(自動の占有 {auto:true} が残る)、そのまま落ちた
  updateTask(t.id, { status: "doing" }, AI2);
  // 前のセッションの記録は、占有が切れるほど前(別の作業として区切る)
  spreadLogs(t.id, Date.now() - 26 * 3600_000);
  getDb().update(tasksT).set({ claimedAt: new Date(Date.now() - 25 * 3600_000).toISOString() }).where(eq(tasksT.id, t.id)).run();
  claimTask(t.id, AI1);
  const r = completeTask(t.id, "やりました", AI1)!;
  assert.match(r.unreadHumanComment ?? "", /CSV/);
});

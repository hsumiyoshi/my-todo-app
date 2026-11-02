/**
 * 20回目のレビュー対応のテスト。
 * 人間が引き取った後の占有・片付けを望んだらしい回答の守り・コメント欄の回答の宛先・取り下げの印・紛らわしい選択肢を固定する
 */
import "./setup";
import { reportWithOpenNext } from "./reports";
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog } from "../lib/schema";
import { addComment, archiveRequestPending, claimTask, completeTask, createTask, getTask, reviewTask, silentHumanTurn, updateTask } from "../lib/tasks";
import { answerQuestion, answerViaCommentWithTask, askQuestion } from "../lib/questions";
import { sessionView } from "../lib/aiView";
import { buildBriefing } from "../lib/briefing";

const AI1 = "ai:claude-code:r20a";
const AI2 = "ai:claude-code:r20b";
const spreadLogs = (id: string) => {
  const base = Date.now() - 60_000;
  const logs = getDb().select().from(activityLog).where(eq(activityLog.taskId, id)).all();
  logs.sort((a, b) => a.id - b.id).forEach((l, i) =>
    getDb().update(activityLog).set({ createdAt: new Date(base + i * 10).toISOString() }).where(eq(activityLog.id, l.id)).run()
  );
};
const takenOver = () => {
  const t = createTask({ title: "人間が引き取る", status: "todo" }, "human");
  claimTask(t.id, AI1);
  spreadLogs(t.id);
  updateTask(t.id, { status: "doing" }, "human");
  return t;
};

test("人間が引き取った後の質問に「自分でやる」と答えたら、手伝いのAIに占有を戻さない", () => {
  const t = takenOver();
  const q = askQuestion(t.id, "手伝いを続けますか?", ["手伝いを続ける", "自分でやる"], AI1);
  answerQuestion(q.id, "自分でやる", "human");
  const after = getTask(t.id)!;
  assert.equal(after.status, "doing");
  assert.equal(after.claimedBy, null);
  assert.equal(sessionView(AI1).buckets.inProgress.some((i) => i.id === t.id), false);
});

test("人間が引き取った後に claim を取り直したら記録を残し、人間が着手した印を消す", () => {
  const t = takenOver();
  assert.equal(sessionView(AI1).buckets.inProgress.find((i) => i.id === t.id)?.detail?.humanStarted, true);
  claimTask(t.id, AI1);
  assert.equal(sessionView(AI1).buckets.inProgress.find((i) => i.id === t.id)?.detail?.humanStarted, undefined);
});

test("人間が作業中にしたタスクから手伝いのAIが status=todo で手を引いたら、作業中のまま占有だけ外す", () => {
  const t = takenOver();
  const after = updateTask(t.id, { status: "todo" }, AI1)!;
  assert.equal(after.status, "doing");
  assert.equal(after.claimedBy, null);
  const unclaims = getDb().select().from(activityLog).where(eq(activityLog.taskId, t.id)).all().filter((l) => l.action === "unclaim");
  assert.equal(unclaims.length, 1);
});

test("片付けを望んだらしい回答の後は、指示書の先頭で聞き直させる。聞き直した後は出さない", () => {
  const t = createTask({ title: "指示書の守り", status: "todo", assigneeType: "ai" }, "human");
  answerQuestion(askQuestion(t.id, "まだ要る?", ["Archive する", "続ける"], AI1).id, "アーカイブして", "human");
  assert.equal(archiveRequestPending(t.id), true);
  assert.match(buildBriefing(t.id)!.markdown, /片付けを望んだ可能性/);
  askQuestion(t.id, "片付けてよいですか?", ["Archive する", "続ける"], AI1);
  assert.equal(archiveRequestPending(t.id), false);
});

test("コメント欄の回答は、選択肢が一致する1つの質問への回答にする", () => {
  const t = createTask({ title: "選択肢で宛先", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  askQuestion(t.id, "形式は?", ["CSV", "PDF"], AI1);
  const second = askQuestion(t.id, "まだ要る?", ["Archive する", "続ける"], AI1);
  const res = answerViaCommentWithTask(t.id, "続ける", "human");
  assert.equal(res?.question.id, second.id);
});

test("取り下げの後に別のセッションが完了していれば、差し戻しの欄に古い取り下げの印を出さない", () => {
  const t = createTask({ title: "別のセッションの完了", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI2);
  askQuestion(t.id, "形式は?", undefined, AI2);
  updateTask(t.id, { status: "todo" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  completeTask(t.id, "やった", AI1);
  reviewTask(t.id, "reject", "違う", "human");
  assert.equal(silentHumanTurn(t.id).withdrawnQuestion, undefined);
});

test("片付けの語で始まり対象の無い選択肢(「アーカイブしておく」)は受付で断る", () => {
  const t = createTask({ title: "すり抜け", status: "todo", assigneeType: "ai" }, "human");
  assert.throws(() => askQuestion(t.id, "どうする?", ["アーカイブしておく", "続ける"], AI1), /紛らわしい/);
  askQuestion(t.id, "どうする?", ["古いログをアーカイブしておく", "続ける"], AI1);
});

test("理由に「〜を」を含む「Archive する(…)」も紛らわしい選択肢として断る", () => {
  const t = createTask({ title: "理由つき", status: "todo", assigneeType: "ai" }, "human");
  assert.throws(() => askQuestion(t.id, "どうする?", ["Archive する(ログを見たので)", "続ける"], AI1), /紛らわしい/);
});

test("選択肢と一致する回答は、片付けの語を含んでいても聞き直しの印を付けない", () => {
  const t = createTask({ title: "選択肢どおり", status: "todo", assigneeType: "ai" }, "human");
  const q = askQuestion(t.id, "どうする?", ["Archive する", "古いログをアーカイブして続ける"], AI1);
  answerQuestion(q.id, "古いログをアーカイブして続ける", "human");
  assert.equal(archiveRequestPending(t.id), false);
});

test("コメント欄の「アーカイブする」も、片付けを聞いた質問への回答にする", () => {
  const t = createTask({ title: "表記ゆれの宛先", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  askQuestion(t.id, "形式は?", ["CSV", "PDF"], AI1);
  const second = askQuestion(t.id, "まだ要る?", ["Archive する", "続ける"], AI1);
  const res = answerViaCommentWithTask(t.id, "アーカイブする", "human");
  assert.equal(res?.question.id, second.id);
  assert.equal(getTask(t.id)!.status, "archived");
});

test("日課の差し戻しを次回分へ引き継ぐ時、作業中に返していなかった指示も理由に添える", () => {
  const db = getDb();
  const t = createTask({ title: "日課の指示", status: "todo", assigneeType: "ai", recur: "day", acceptance: "出力がある" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  addComment(t.id, "列名は日本語にして", "human");
  // 同じミリ秒の記録で前後が決まらないよう、時刻を離す
  spreadLogs(t.id);
  reportWithOpenNext(t.id, AI1, "やった");
  reviewTask(t.id, "reject", "コメント参照", "human");
  const carried = db.select().from(activityLog).all().filter((l) => l.action === "review" && (l.detail ?? "").includes(`"carriedFrom":"${t.id}"`));
  assert.equal(carried.length, 1);
  assert.match(JSON.parse(carried[0].detail!).reason, /列名は日本語にして/);
});

test("完了の記録が無い Archive は検収できない", () => {
  const t = createTask({ title: "手で片付け", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "archived" }, "human");
  assert.throws(() => reviewTask(t.id, "reject", "違う", "human"), /選べる報告がありません/);
});

test("回答を受け取って claim した後に手を引いても、同じ回答を回答済みに出し直さない", () => {
  const t = createTask({ title: "受け取り済み", status: "todo", assigneeType: "ai" }, "human");
  answerQuestion(askQuestion(t.id, "形式は?", ["CSV", "PDF"], AI1).id, "CSV", "human");
  spreadLogs(t.id);
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "todo" }, AI1);
  assert.equal(sessionView(AI1).buckets.answered.some((i) => i.id === t.id), false);
});

test("重ねた質問に古い順で答えても、片付けを望んだらしい回答の印を残す", () => {
  const t = createTask({ title: "古い順", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  const q1 = askQuestion(t.id, "片付けますか?", ["Archive する", "続ける"], AI1);
  const q2 = askQuestion(t.id, "形式は?", ["CSV", "JSON"], AI1);
  answerQuestion(q1.id, "アーカイブして", "human");
  answerQuestion(q2.id, "CSV", "human");
  assert.equal(archiveRequestPending(t.id), true);
});

/**
 * 23回目のQAの壊し方(qa/mutants-r23.mjs)のうち、素通りした物を塞ぐテスト。
 * HEAD(967e8c9)ではすべて通り、対応する壊し方を当てると失敗する。tests/ に置いて使う
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog } from "../lib/schema";
import {
  addComment,
  addNote,
  archiveByFollowUp,
  archiveRequestPending,
  claimTask,
  completeTask,
  createTask,
  getTask,
  updateTask,
} from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";

const AI1 = "ai:claude-code:r23a";
const AI2 = "ai:claude-code:r23b";

/** 記録の時刻を古い順に10ミリ秒ずつ離して過去へ置く(同じミリ秒で順序が揺れないように) */
const spreadLogs = (id: string, back = 60_000) => {
  const base = Date.now() - back;
  const logs = getDb().select().from(activityLog).where(eq(activityLog.taskId, id)).all();
  logs.sort((a, b) => a.id - b.id).forEach((l, i) =>
    getDb().update(activityLog).set({ createdAt: new Date(base + i * 10).toISOString() }).where(eq(activityLog.id, l.id)).run()
  );
};
const archiveAnswered = (title: string) => {
  const t = createTask({ title, status: "todo", assigneeType: "ai" }, "human");
  const q = askQuestion(t.id, "もう不要では?", ["Archive する", "続ける"], AI1);
  answerQuestion(q.id, "アーカイブして", "human");
  spreadLogs(t.id);
  return t;
};
const hook = () => {
  const bodies: Record<string, unknown>[] = [];
  const orig = globalThis.fetch;
  process.env.DISPATCH_WEBHOOK_URL = "http://hook.invalid/";
  globalThis.fetch = (async (_u: unknown, init: { body: string }) => {
    bodies.push(JSON.parse(init.body));
    return new Response("{}");
  }) as unknown as typeof fetch;
  return {
    bodies,
    settle: () => new Promise((r) => setTimeout(r, 20)),
    restore: () => {
      globalThis.fetch = orig;
      delete process.env.DISPATCH_WEBHOOK_URL;
    },
  };
};

test("R23-M1 AIの「Archive する」は書き足しの片付けに使わず、エラーにもしない", () => {
  const t = archiveAnswered("M1");
  assert.equal(archiveByFollowUp(t.id, "Archive する", AI1), null);
  assert.equal(getTask(t.id)!.status, "todo");
});

test("R23-M3 書き足しで片付けた時も、人間の「Archive する」を履歴に残す", () => {
  const t = archiveAnswered("M3");
  const done = archiveByFollowUp(t.id, "Archive する", "human");
  assert.equal(done?.status, "archived");
  const texts = getDb()
    .select()
    .from(activityLog)
    .where(and(eq(activityLog.taskId, t.id), eq(activityLog.action, "comment"), eq(activityLog.actor, "human")))
    .all()
    .map((c) => JSON.parse(c.detail ?? "{}").text);
  assert.ok(texts.includes("Archive する"), JSON.stringify(texts));
});

test("R23-M5 書き足しで片付けた後に人間が戻しても、片付けを望んだ印は残す(AIは聞き直す)", () => {
  const t = archiveAnswered("M5");
  archiveByFollowUp(t.id, "Archive する", "human");
  updateTask(t.id, { status: "todo" }, "human");
  assert.equal(archiveRequestPending(t.id), true);
});

test("R23-M6 2行目に理由を添えた「続ける」でも、片付けを望んだ印を外す", () => {
  const t = archiveAnswered("M6");
  addComment(t.id, "続ける\nやっぱり必要でした", "human");
  assert.equal(archiveRequestPending(t.id), false);
});

test("R23-M7 AIの「続ける」のコメントでは、片付けを望んだ印を外さない", () => {
  const t = archiveAnswered("M7");
  addComment(t.id, "続ける", AI1);
  assert.equal(archiveRequestPending(t.id), true);
});

test("R23-M38 「続ける」で始まっても片付けを望む書き足しでは、印を外さない", () => {
  const t = archiveAnswered("M38");
  addComment(t.id, "続けるのはやめてアーカイブして", "human");
  assert.equal(archiveRequestPending(t.id), true);
});

test("R23-M8 前のAIの定型記録(note)は、読み落としの起点にしない", () => {
  const t = createTask({ title: "M8", status: "todo", assigneeType: "ai" }, "human");
  addComment(t.id, "出力はCSVにして", "human");
  addNote(t.id, "📅 予定を確認", AI2);
  spreadLogs(t.id);
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "doing" }, AI1);
  const r = completeTask(t.id, "やりました", AI1)!;
  assert.match(r.unreadHumanComment ?? "", /CSV/);
});

test("R23-M9 前のセッションの自動の占有(発言なし)は、読み落としの起点にしない", () => {
  const t = createTask({ title: "M9", status: "todo", assigneeType: "ai" }, "human");
  addComment(t.id, "出力はCSVにして", "human");
  // 前のセッションは claim_task を使わず作業中にした(自動の占有 {auto:true} が残る)。その後に手を引いた
  updateTask(t.id, { status: "doing" }, AI2);
  updateTask(t.id, { status: "todo" }, AI2);
  spreadLogs(t.id);
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "doing" }, AI1);
  const r = completeTask(t.id, "やりました", AI1)!;
  assert.match(r.unreadHumanComment ?? "", /CSV/);
});

test("R23-M11 受け入れ条件の無い日課でも、作業中の指示を読み落としとして返す", () => {
  const t = createTask({ title: "M11", status: "todo", assigneeType: "ai", recur: "day" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  addComment(t.id, "今日はログも見て", "human");
  const r = completeTask(t.id, "やりました", AI1)!;
  assert.equal(r.unreadHumanComment, "今日はログも見て");
});

test("R23-M12 指示と書き換えの両方がある日課は、返していない指示と書き換えた欄の両方を返す", () => {
  const t = createTask({ title: "M12", status: "todo", assigneeType: "ai", recur: "day", acceptance: "出力がある" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  // 着手の記録を過去へずらす(同じミリ秒の書き換えは「着手の後」と数えず、CI でたまに落ちた)
  spreadLogs(t.id);
  updateTask(t.id, { acceptance: "出力とログがある" }, "human");
  addComment(t.id, "ログも添えて", "human");
  const r = completeTask(t.id, "やりました", AI1)!;
  assert.equal(r.unreadHumanComment, "ログも添えて");
  assert.deepEqual(r.humanChangedFields, ["acceptance"]);
});

test("R23-M28 書き換えだけの日課は、書き換えた欄だけを返す", () => {
  const t = createTask({ title: "M28", status: "todo", assigneeType: "ai", recur: "day", acceptance: "出力がある" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  // 着手の記録を過去へずらす(同じミリ秒の書き換えは「着手の後」と数えず、CI でたまに落ちた)
  spreadLogs(t.id);
  updateTask(t.id, { acceptance: "出力とログがある" }, "human");
  const r = completeTask(t.id, "やりました", AI1)!;
  assert.equal(r.unreadHumanComment, undefined);
  assert.deepEqual(r.humanChangedFields, ["acceptance"]);
});

test("R23-M13〜M16 片付けの言い回しの選択肢(当タスク・しておく・お願い・に入れる)は断る", () => {
  const t = createTask({ title: "M13-16", status: "todo", assigneeType: "ai" }, "human");
  for (const ng of ["当タスクをアーカイブする", "このタスクをアーカイブしておく", "Archive お願い", "アーカイブに入れる"]) {
    assert.throws(() => askQuestion(t.id, "どうする?", [ng, "続ける"], AI1), /紛らわしい/, ng);
  }
});

test("R23-M25 片付けを望んだらしい委任は、手を引いて Todo に戻っても webhook で起こさない", async () => {
  const h = hook();
  try {
    const t = archiveAnswered("M25");
    claimTask(t.id, AI1);
    updateTask(t.id, { status: "doing" }, AI1);
    await h.settle();
    h.bodies.length = 0;
    updateTask(t.id, { status: "todo" }, AI1);
    await h.settle();
    assert.equal(h.bodies.filter((b) => (b.task as { id: string }).id === t.id).length, 0);
  } finally {
    h.restore();
  }
});

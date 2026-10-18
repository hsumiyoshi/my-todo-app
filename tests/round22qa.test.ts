/**
 * 22回目のQAの壊し方(mutants-r22.mjs)のうち、素通りした物を塞ぐテスト。
 * HEAD(d86650f)ではすべて通り、対応する壊し方を当てると失敗する。tests/ に置いて使う
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog, tasks } from "../lib/schema";
import { addComment, addNote, archiveRequestPending, claimTask, completeTask, createTask, releaseStaleAssignments, updateTask } from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { pickAnswerTarget } from "../lib/answerTarget";
import { sessionView } from "../lib/aiView";

const AI1 = "ai:claude-code:r22a";
const AI2 = "ai:claude-code:r22b";
/** 記録の時刻を古い順に10ミリ秒ずつ離して過去へ置く(同じミリ秒で順序が揺れないように) */
const spreadLogs = (id: string, back = 60_000) => {
  const base = Date.now() - back;
  const logs = getDb().select().from(activityLog).where(eq(activityLog.taskId, id)).all();
  logs.sort((a, b) => a.id - b.id).forEach((l, i) =>
    getDb().update(activityLog).set({ createdAt: new Date(base + i * 10).toISOString() }).where(eq(activityLog.id, l.id)).run()
  );
};
const archiveAnswered = (title: string, asker = AI1, extra: Record<string, unknown> = {}) => {
  const t = createTask({ title, status: "todo", assigneeType: "ai", ...extra }, "human");
  const q = askQuestion(t.id, "もう不要では?", ["Archive する", "続ける"], asker);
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

test("R22-M3 片付けの回答は、選択肢の無い古い質問ではなく「Archive する」を出した質問へ入れる", () => {
  const open = [{ id: 1, options: [] as string[] }, { id: 2, options: ["Archive する", "続ける"] }];
  assert.equal(pickAnswerTarget(open, "Archive する")?.id, 2);
});

test("R22-M6/M7/M8/M11 片付けの言い回しの選択肢は、助詞の有無・括弧・「済み」があっても断る", () => {
  const t = createTask({ title: "M6-11", status: "todo", assigneeType: "ai" }, "human");
  for (const ng of ["Archive お願いします", "アーカイブへ(古いので)", "アーカイブ済み", "このタスクアーカイブして"]) {
    assert.throws(() => askQuestion(t.id, "どうする?", [ng, "続ける"], AI1), /紛らわしい/, ng);
  }
});

test("R22-M12 人間の定型記録(📅 など)では、片付けを望んだらしい回答の印を外さない", () => {
  const t = archiveAnswered("M12");
  addNote(t.id, "📅 予定に合わせて締切を変更", "human");
  assert.equal(archiveRequestPending(t.id), true);
});

test("R22-M14 回答の後に人間が書き足したら、回答済みの欄でも聞き直しの印を外す", () => {
  const t = archiveAnswered("M14");
  // 選択肢と同じ言葉で書き足す(53ef76f は「続ける」と同じ言葉の時だけ印を外す)
  addComment(t.id, "続ける", "human");
  const it = sessionView(AI1).buckets.answered.find((v) => v.id === t.id);
  assert.ok(it, "回答済みの欄に出る");
  assert.equal(it.detail?.archiveRequested, undefined);
});

test("R22-M15 作業中に受け入れ条件を書き換えた日課は、コメントが無くても書き換えた欄を返す", () => {
  const t = createTask({ title: "M15", status: "todo", assigneeType: "ai", recur: "day", acceptance: "出力がある" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  updateTask(t.id, { acceptance: "出力と件数がある" }, "human");
  spreadLogs(t.id);
  const res = completeTask(t.id, "やった", AI1)!;
  assert.deepEqual(res.humanChangedFields, ["acceptance"]);
  assert.equal(res.task.reviewedAt, null);
});

/** 前のセッション AI2 は手を引き、claim だけ残した AI1 の後で、AI1 がもう一度着手する */
const claimOnlyPrior = (title: string) => {
  const t = createTask({ title, status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI2);
  updateTask(t.id, { status: "todo" }, AI2);
  addComment(t.id, "次の人はXも直して", "human");
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "todo" }, AI1);
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "doing" }, AI1);
  spreadLogs(t.id);
  return t;
};

test("R22-M18 自分の前の claim は「前のセッション」に数えず、前のセッションへの指示を作業中の欄に出す", () => {
  const t = claimOnlyPrior("M18");
  const it = sessionView(AI1).buckets.inProgress.find((v) => v.id === t.id);
  assert.deepEqual(it?.detail?.earlierInstructions, ["次の人はXも直して"]);
});

test("R22-M19 自分の前の claim は「前のセッション」に数えず、前のセッションへの指示を完了の知らせに出す", () => {
  const t = claimOnlyPrior("M19");
  assert.equal(completeTask(t.id, "やった", AI1)!.unreadHumanComment, "次の人はXも直して");
});

test("R22-M16/M17 claim だけして手を引いた前のセッションへの指示も、作業中の欄と完了の知らせに出す", () => {
  const t = createTask({ title: "M16", status: "todo", assigneeType: "ai" }, "human");
  claimTask(t.id, AI2);
  addComment(t.id, "Yの形式で", "human");
  updateTask(t.id, { status: "todo" }, AI2);
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "doing" }, AI1);
  spreadLogs(t.id);
  const it = sessionView(AI1).buckets.inProgress.find((v) => v.id === t.id);
  assert.deepEqual(it?.detail?.earlierInstructions, ["Yの形式で"]);
  assert.equal(completeTask(t.id, "やった", AI1)!.unreadHumanComment, "Yの形式で");
});

test("R22-M20 占有の無い作業中(人間が作業中にした委任)をAIが Todo へ戻しても「手を引いた」理由を付けない", async () => {
  const h = hook();
  try {
    const t = createTask({ title: "M20", status: "todo", assigneeType: "ai" }, "human");
    updateTask(t.id, { status: "doing" }, "human");
    await h.settle();
    h.bodies.length = 0;
    updateTask(t.id, { status: "todo" }, AI1);
    await h.settle();
    assert.equal(h.bodies.length, 1);
    assert.equal(h.bodies[0].reason, undefined);
  } finally {
    h.restore();
  }
});

test("R22-M21 名指しを外す自動の戻しでは、片付けを望んだらしい委任を起こさない", async () => {
  const h = hook();
  try {
    const t = archiveAnswered("M21", "ai:claude-code:r22n", { assigneeId: "claude-code:r22n" });
    const old = new Date(Date.now() - 25 * 3600_000).toISOString();
    getDb().update(tasks).set({ updatedAt: old }).where(eq(tasks.id, t.id)).run();
    await h.settle();
    h.bodies.length = 0;
    const released = releaseStaleAssignments();
    await h.settle();
    assert.ok(released.some((r) => r.id === t.id), "名指しは外れる");
    assert.equal(h.bodies.filter((b) => (b.task as { id: string }).id === t.id).length, 0);
  } finally {
    h.restore();
  }
});

test("R22-M22 前のセッションへの指示は着手の時刻で区切り、着手の後の指示を混ぜない", () => {
  const t = createTask({ title: "M22", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI2);
  updateTask(t.id, { status: "todo" }, AI2);
  addComment(t.id, "前の人への指示", "human");
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "doing" }, AI1);
  addComment(t.id, "着手の後の指示", "human");
  spreadLogs(t.id);
  // 占有の時刻だけ延ばす(記録は過去に置いたので、占有の時刻はすべての記録より後になる)
  updateTask(t.id, { priority: 1 }, AI1);
  const it = sessionView(AI1).buckets.inProgress.find((v) => v.id === t.id);
  assert.deepEqual(it?.detail?.earlierInstructions, ["前の人への指示"]);
});


test("R22-M27 前のセッションが手放した後・自分の着手の前の書き換えは、完了の「書き換えた欄」に出さない(指示書で読んでいる)", () => {
  const t = createTask({ title: "M27", status: "todo", assigneeType: "ai", acceptance: "出力がある" }, "human");
  updateTask(t.id, { status: "doing" }, AI2);
  updateTask(t.id, { status: "todo" }, AI2);
  updateTask(t.id, { acceptance: "出力と件数がある" }, "human");
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "doing" }, AI1);
  spreadLogs(t.id);
  assert.equal(completeTask(t.id, "やった", AI1)!.humanChangedFields, undefined);
});

test("R22-M28 前のセッションへの指示が2件あれば、作業中の欄に2件とも添える", () => {
  const t = createTask({ title: "M28", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI2);
  updateTask(t.id, { status: "todo" }, AI2);
  addComment(t.id, "Aも直して", "human");
  addComment(t.id, "Bも直して", "human");
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "doing" }, AI1);
  spreadLogs(t.id);
  const it = sessionView(AI1).buckets.inProgress.find((v) => v.id === t.id);
  assert.deepEqual(it?.detail?.earlierInstructions, ["Aも直して", "Bも直して"]);
});

/**
 * 21回目のQAの壊し方(mutants-r21.mjs)のうち、素通りした物を塞ぐテスト。
 * HEAD(982a302)ではすべて通り、対応する壊し方を当てると失敗する。tests/ に置いて使う
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog } from "../lib/schema";
import { archiveRequestPending, claimTask, createTask, getTask, reviewTask, silentHumanTurn, updateTask } from "../lib/tasks";
import { answerQuestion, answerViaCommentWithTask, askQuestion } from "../lib/questions";
import { sessionView } from "../lib/aiView";

const AI1 = "ai:claude-code:r21a";
const wait = (ms: number) => {
  const end = Date.now() + ms;
  while (Date.now() < end);
};
const bucketOf = (me: string, id: string) => {
  const b = sessionView(me).buckets;
  for (const k of Object.keys(b) as (keyof typeof b)[]) {
    const it = b[k].find((v) => v.id === id);
    if (it) return { bucket: k, detail: it.detail ?? {} };
  }
  return null;
};
const aiTask = (title: string) => {
  const t = createTask({ title, status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  return t;
};
/** webhook を受け取る偽の fetch。送った本文を返す */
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

test("R21-M2 AI担当の作業中は、人間が作業中にした物でも占有したAIの status=todo で Todo へ戻る", () => {
  const t = createTask({ title: "M2", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, "human");
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "todo" }, AI1);
  assert.equal(getTask(t.id)?.status, "todo");
  assert.equal(getTask(t.id)?.claimedBy, null);
});

test("R21-M3 自分が作業中にした人間担当は、status=todo で Todo へ戻る(人間の作業中ではない)", () => {
  const t = createTask({ title: "M3", status: "todo" }, "human");
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "doing" }, AI1);
  updateTask(t.id, { status: "todo" }, AI1);
  assert.equal(getTask(t.id)?.status, "todo");
});

test("R21-M4/M5/M6 コメント欄の回答先は、先頭の行が1つの質問の選択肢と完全に一致する時だけ選ぶ", () => {
  // M4: 選択肢で始まるだけの文は一致に数えない(最も古い質問へ)
  const a = aiTask("M4");
  const a1 = askQuestion(a.id, "進め方は?", ["A案", "B案"], AI1);
  askQuestion(a.id, "形式は?", ["CSV", "JSON"], AI1);
  assert.equal(answerViaCommentWithTask(a.id, "CSVで。列名は日本語", "human")?.question.id, a1.id);
  // M5: 一致する質問が2つなら、最も古い質問へ
  const b = aiTask("M5");
  const b1 = askQuestion(b.id, "進め方は?", ["A案", "B案"], AI1);
  askQuestion(b.id, "テストは?", ["続ける", "やめる"], AI1);
  askQuestion(b.id, "ログは?", ["続ける", "止める"], AI1);
  assert.equal(answerViaCommentWithTask(b.id, "続ける", "human")?.question.id, b1.id);
  // M6: 2行目に理由を添えても、先頭の行で選ぶ
  const c = aiTask("M6");
  askQuestion(c.id, "進め方は?", ["A案", "B案"], AI1);
  const c2 = askQuestion(c.id, "形式は?", ["CSV", "JSON"], AI1);
  assert.equal(answerViaCommentWithTask(c.id, "CSV\n列名は日本語で", "human")?.question.id, c2.id);
});

test("R21-M8 聞き直して「続ける」と答えたら、前の判断待ちの「アーカイブして」の印は消える", () => {
  const t = aiTask("M8");
  const q1 = askQuestion(t.id, "片付けますか?", ["Archive する", "続ける"], AI1);
  wait(3);
  answerQuestion(q1.id, "アーカイブして", "human");
  wait(3);
  const q2 = askQuestion(t.id, "確認です。片付けますか?", ["Archive する", "続ける"], AI1);
  wait(3);
  answerQuestion(q2.id, "続ける", "human");
  assert.equal(archiveRequestPending(t.id), false);
  const it = bucketOf(AI1, t.id);
  assert.equal(it?.bucket, "answered");
  assert.equal(it?.detail.archiveRequested, undefined);
});

test("R21-M10 完了の記録が無いタスクは承認もできない", () => {
  const t = createTask({ title: "M10", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "archived" }, "human");
  assert.throws(() => reviewTask(t.id, "approve", undefined, "human"), /選べる報告がありません/);
  assert.equal(getTask(t.id)?.reviewedAt, null);
});

test("R21-M17 片付けの語で始まっても、対象(「〜を」)のある選択肢は受け付ける", () => {
  const t = aiTask("M17");
  assert.doesNotThrow(() => askQuestion(t.id, "古いログは?", ["アーカイブ済みのログを残す", "消す"], AI1));
});

test("R21-M18 取り下げの後に人間が自分で完了して戻しても、取り下げの印は残す", () => {
  const t = createTask({ title: "M18", status: "todo", assigneeType: "ai" }, "human");
  claimTask(t.id, AI1);
  updateTask(t.id, { status: "doing" }, AI1);
  askQuestion(t.id, "形式は?", undefined, AI1);
  updateTask(t.id, { status: "todo" }, "human");
  updateTask(t.id, { status: "done" }, "human");
  updateTask(t.id, { status: "todo" }, "human");
  assert.equal(silentHumanTurn(t.id).withdrawnQuestion, "形式は?");
});

test("R21-M11/M13/M20 手を引いた委任は理由つきで1回だけ起こす(同じ日の2回目は送らない)", async () => {
  const h = hook();
  try {
    const t = createTask({ title: "M13", status: "todo", assigneeType: "ai" }, "human");
    await h.settle();
    h.bodies.length = 0;
    claimTask(t.id, AI1);
    updateTask(t.id, { status: "todo" }, AI1);
    await h.settle();
    assert.equal(h.bodies.length, 1);
    assert.equal(h.bodies[0].reason, "unclaimed");
    claimTask(t.id, AI1);
    updateTask(t.id, { status: "todo" }, AI1);
    await h.settle();
    assert.equal(h.bodies.length, 1);
  } finally {
    h.restore();
  }
});

test("R21-M12 webhook に名指しを載せる", async () => {
  const h = hook();
  try {
    createTask({ title: "M12", status: "todo", assigneeType: "ai", assigneeId: "claude-code:named" }, "human");
    await h.settle();
    const sent = h.bodies.find((b) => (b.task as { title: string }).title === "M12");
    assert.equal((sent?.task as { assigneeId: string | null }).assigneeId, "claude-code:named");
  } finally {
    h.restore();
  }
});

test("R21-M21 「Archive する」の回答で片付けた委任には ai_task_ready を送らない", async () => {
  const t = aiTask("M21");
  const q = askQuestion(t.id, "片付けますか?", ["Archive する", "続ける"], AI1);
  const h = hook();
  try {
    answerQuestion(q.id, "Archive する", "human");
    await h.settle();
    assert.equal(getTask(t.id)?.status, "archived");
    assert.equal(h.bodies.length, 0);
  } finally {
    h.restore();
  }
});
void eq; void activityLog; void getDb;

/**
 * 21回目のQAで見つけたバグの再現テスト。HEAD(982a302)ではすべて失敗する(直ったら通る)。tests/ に置いて使う
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { addComment, archiveRequestPending, claimTask, createTask, revertStatus, updateTask } from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { sessionView } from "../lib/aiView";

const AI1 = "ai:claude-code:r21a";
const AI2 = "ai:claude-code:r21b";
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
const archiveAsked = (title: string) => {
  const t = createTask({ title, status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  const q = askQuestion(t.id, "片付けますか?", ["Archive する", "続ける"], AI1);
  wait(3);
  answerQuestion(q.id, "アーカイブして", "human");
  wait(3);
  return t;
};

test("BUG-1a 「アーカイブして」の後に質問者が claim しても、片付けを望んだ印を残す(委任の欄に印なしで出さない)", () => {
  const t = archiveAsked("1a");
  claimTask(t.id, AI1);
  const it = bucketOf(AI1, t.id);
  // 21回目の直し: 受け取った後は委任の欄に、聞き直しの印を付けて出す(next_ai_tasks では reask に回る)
  assert.equal(it?.detail.archiveRequested, true);
});

test("BUG-1b 「アーカイブして」の後に質問者が受け取りのコメントを書いても、別のセッションの委任の欄に印なしで出さない", () => {
  const t = archiveAsked("1b");
  addComment(t.id, "回答を受け取りました", AI1);
  for (const me of [AI1, AI2]) {
    const it = bucketOf(me, t.id);
    assert.ok(it?.bucket !== "delegatedTodo" || it.detail.archiveRequested === true, `${me}: ${JSON.stringify(it)}`);
  }
});

test("BUG-2 「Archive する」で片付けて取り下げた重ねた質問は、戻した後に片付けを望んだ回答と見なさない", () => {
  const t = createTask({ title: "2", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  const q1 = askQuestion(t.id, "片付けますか?", ["Archive する", "続ける"], AI1);
  askQuestion(t.id, "重複の方も片付けますか?", ["Archive する", "続ける"], AI1);
  wait(3);
  answerQuestion(q1.id, "Archive する", "human");
  wait(3);
  revertStatus(t.id, "human", "archived");
  assert.equal(archiveRequestPending(t.id), false);
});

test("BUG-3 作業中から status=todo で手を引く往復でも、webhook は理由つきで1日1回まで", async () => {
  const bodies: Record<string, unknown>[] = [];
  const orig = globalThis.fetch;
  process.env.DISPATCH_WEBHOOK_URL = "http://hook.invalid/";
  globalThis.fetch = (async (_u: unknown, init: { body: string }) => {
    bodies.push(JSON.parse(init.body));
    return new Response("{}");
  }) as unknown as typeof fetch;
  try {
    const t = createTask({ title: "3", status: "todo", assigneeType: "ai" }, "human");
    await new Promise((r) => setTimeout(r, 20));
    bodies.length = 0;
    for (let i = 0; i < 3; i++) {
      claimTask(t.id, AI1);
      updateTask(t.id, { status: "doing" }, AI1);
      updateTask(t.id, { status: "todo" }, AI1);
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(bodies.length, 1, JSON.stringify(bodies.map((b) => b.reason ?? null)));
    assert.equal(bodies[0].reason, "unclaimed");
  } finally {
    globalThis.fetch = orig;
    delete process.env.DISPATCH_WEBHOOK_URL;
  }
});

test("BUG-4 片付けの意味の選択肢(「このタスクをアーカイブする」「アーカイブをお願いします」)は質問の受付で断る", () => {
  for (const opt of ["このタスクをアーカイブする", "アーカイブをお願いします", "Ａｒｃｈｉｖｅ する"]) {
    const t = createTask({ title: `4 ${opt}`, status: "todo", assigneeType: "ai" }, "human");
    updateTask(t.id, { status: "doing" }, AI1);
    assert.throws(() => askQuestion(t.id, "片付けますか?", [opt, "続ける"], AI1), /紛らわしい/, opt);
  }
});

test("BUG-5 「archive フォルダへ移す」のような作業の中身の選択肢は、片付けの選択肢が無ければ受け付ける", () => {
  const t = createTask({ title: "5", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  assert.doesNotThrow(() => askQuestion(t.id, "古いログの置き場は?", ["archive フォルダへ移す", "old フォルダへ移す"], AI1));
});

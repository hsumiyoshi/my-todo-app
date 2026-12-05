/**
 * #1061: タスクを頼む時に、AI のモデルと effort を決める。決めるのは人間だけ。
 * 受けた AI は、その設定で作業用の子の会話を立てる(MCP の説明に決まりを書く)
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { completeTask, createTask, getTask, reviewTask, updateTask, ValidationError } from "../lib/tasks";
import { AI_EFFORTS, AI_MODELS, AI_RUN_RULE, aiRunActorError, aiRunLabel, aiRunOf, parseAiRun } from "../lib/aiRun";
import { eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { tasks } from "../lib/schema";

const ME = "claude-code:r1061";
const AI = `ai:${ME}`;
const throwsWith = (fn: () => unknown, re: RegExp) => assert.throws(fn, (e: unknown) => e instanceof ValidationError && re.test(e.message));
const today = () => new Date().toLocaleDateString("sv-SE");

test("人間が頼む時に決めると、タスクに残る。決めない時は空(受けた AI の設定のまま)", () => {
  const t = createTask({ title: "R1061 見積もり", status: "todo", assigneeType: "ai", assigneeId: ME, aiModel: "sonnet", aiEffort: "high" }, "human");
  assert.equal(t.aiModel, "sonnet");
  assert.equal(t.aiEffort, "high");
  const plain = createTask({ title: "R1061 決めない依頼", status: "todo", assigneeType: "ai", assigneeId: ME }, "human");
  assert.equal(plain.aiModel, null);
  assert.equal(plain.aiEffort, null);
  // 片方だけも決められる
  const only = createTask({ title: "R1061 effort だけ", status: "todo", assigneeType: "ai", assigneeId: ME, aiEffort: "max" }, "human");
  assert.deepEqual([only.aiModel, only.aiEffort], [null, "max"]);
});

test("決まった名前でなければ断る", () => {
  throwsWith(() => createTask({ title: "R1061 違う名前", status: "todo", aiModel: "gpt" }, "human"), /モデルは opus・sonnet・haiku・fable/);
  throwsWith(() => createTask({ title: "R1061 違う effort", status: "todo", aiEffort: "ultra" }, "human"), /effort は low・medium・high・xhigh・max/);
  const t = createTask({ title: "R1061 直す", status: "todo", assigneeType: "ai" }, "human");
  throwsWith(() => updateTask(t.id, { aiModel: "Opus" }, "human"), /モデルは/);
  assert.equal(getTask(t.id)!.aiModel, null, "断った時は何も変えない");
});

test("人間は詳細で変えられ、空で外せる", () => {
  const t = createTask({ title: "R1061 変える", status: "todo", assigneeType: "ai", assigneeId: ME }, "human");
  updateTask(t.id, { aiModel: "opus", aiEffort: "xhigh" }, "human");
  assert.deepEqual([getTask(t.id)!.aiModel, getTask(t.id)!.aiEffort], ["opus", "xhigh"]);
  updateTask(t.id, { aiEffort: "" }, "human");
  assert.deepEqual([getTask(t.id)!.aiModel, getTask(t.id)!.aiEffort], ["opus", null], "effort だけ外す");
  updateTask(t.id, { aiModel: null as unknown as string }, "human");
  assert.equal(getTask(t.id)!.aiModel, null, "null でも外せる");
});

test("AI は決められない(起票でも更新でも断る)。ほかの欄の更新では、人間が決めた値を残す", () => {
  throwsWith(() => createTask({ title: "R1061 AI の起票", status: "todo", assigneeType: "ai", aiModel: "opus" }, AI), /人間が決めます/);
  const t = createTask({ title: "R1061 AI が触る", status: "todo", assigneeType: "ai", assigneeId: ME, aiModel: "haiku", aiEffort: "low" }, "human");
  throwsWith(() => updateTask(t.id, { aiEffort: "max" }, AI), /人間が決めます/);
  throwsWith(() => updateTask(t.id, { aiModel: "" }, AI), /人間が決めます/);
  updateTask(t.id, { status: "doing" }, AI);
  const after = getTask(t.id)!;
  assert.deepEqual([after.status, after.aiModel, after.aiEffort], ["doing", "haiku", "low"]);
});

test("報告・続けての依頼の後も残る。日課は次の回へ写す", () => {
  const t = createTask({ title: "R1061 残る", status: "todo", assigneeType: "ai", assigneeId: ME, aiModel: "opus", aiEffort: "high" }, "human");
  updateTask(t.id, { status: "doing" }, AI);
  completeTask(t.id, "何の話か: 済みました。\n\nあなたの分は、ありません", AI);
  reviewTask(t.id, "reject", "もう一度", "human");
  assert.deepEqual([getTask(t.id)!.aiModel, getTask(t.id)!.aiEffort], ["opus", "high"]);

  const r = createTask(
    { title: "R1061 毎日の確かめ", status: "todo", assigneeType: "ai", assigneeId: ME, recur: "day", scheduledDate: today(), acceptance: "確かめた", aiModel: "sonnet", aiEffort: "medium" },
    "human"
  );
  updateTask(r.id, { status: "doing" }, AI);
  completeTask(r.id, "何の話か: 確かめました。\n\nあなたの分は、ありません", AI);
  const done = reviewTask(r.id, "approve", undefined, "human")!;
  assert.equal(done.status, "done");
  // 次の回は Backlog に作られる(委任の欄に出ない)。recurFrom で探す
  const nextTask = getDb().select().from(tasks).where(eq(tasks.recurFrom, r.id)).get();
  assert.ok(nextTask, "次の回ができる");
  assert.deepEqual([nextTask!.aiModel, nextTask!.aiEffort], ["sonnet", "medium"], "次の回へ写す");
});

test("決まり: 名前の確かめ・人間だけ・短い名前・AI に添える形", () => {
  assert.deepEqual([...AI_MODELS], ["opus", "sonnet", "haiku", "fable"]);
  assert.deepEqual([...AI_EFFORTS], ["low", "medium", "high", "xhigh", "max"]);
  assert.deepEqual(parseAiRun({}), {});
  assert.deepEqual(parseAiRun({ aiModel: "", aiEffort: null }), { aiModel: null, aiEffort: null });
  assert.match(parseAiRun({ aiModel: 1 }).error ?? "", /モデルは/);
  assert.equal(aiRunActorError({ aiModel: "opus" }, "human"), null);
  assert.equal(aiRunActorError({ aiModel: "opus" }, "system"), null, "日課を写す台帳は通す");
  assert.match(aiRunActorError({ aiEffort: "low" }, AI) ?? "", /人間が決めます/);
  assert.equal(aiRunActorError({}, AI), null, "送らなければ断らない");
  assert.equal(aiRunLabel({ aiModel: "opus", aiEffort: "high" }), "Opus・high");
  assert.equal(aiRunLabel({ aiModel: null, aiEffort: "max" }), "max");
  assert.equal(aiRunLabel({}), "");
  assert.deepEqual(aiRunOf({ aiModel: "haiku", aiEffort: null }), { aiRun: { model: "haiku", effort: null } });
  assert.deepEqual(aiRunOf({ aiModel: null, aiEffort: "max" }), { aiRun: { model: null, effort: "max" } }, "effort だけでも添える");
  assert.deepEqual(aiRunOf({ aiModel: null, aiEffort: null }), {}, "無い時は欄を増やさない");
});

test("AI への決まりを、start_session の guide・委任の欄・claim_task・next_ai_tasks に入れる", () => {
  const route = fs.readFileSync(path.join(__dirname, "..", "app/api/mcp/route.ts"), "utf8");
  const near = (key: string, span = 4000) => {
    const at = route.indexOf(key);
    assert.ok(at > 0, key);
    return route.slice(at, at + span);
  };
  assert.ok(near('"claim_task",', 800).includes("${AI_RUN_RULE}"), "claim_task の説明");
  assert.ok(near('"next_ai_tasks",', 1200).includes("${AI_RUN_RULE}"), "next_ai_tasks の説明");
  assert.ok(near("const delegatedSummary = dt.map", 2000).includes("...aiRunOf(v.task)"), "委任の欄に添える");
  assert.ok(near("const brief = (v: ViewItem) => ({", 600).includes("...aiRunOf(v.task)"), "差し戻し・回答の欄にも添える");
  // 10番目(タスクのしおり。#1122 の B)が続く
  assert.ok(route.includes("手を出さない 9) ${AI_RUN_RULE} 10) "), "guide の9番目");
  for (const w of ["create_session", "model・effort", "作業用の子", "claim_task", "実際に動いたモデルと effort", "ask_human", "無い方を指定しない"]) {
    assert.ok(AI_RUN_RULE.includes(w), w);
  }
});

/** #1716 1日のまとめの「(タスク無し)」の印(lib/voice/noTask.ts)と、タスクを読まない AI の名指し(lib/taskless.ts) */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getVoiceDb } from "../lib/voice/db";
import { addDigest, dayDigestOf, digestContext, listDigests } from "../lib/voice/store";
import { registerVoiceTools } from "../lib/voice/mcp";
import { DAY_DIGEST_RULES, forHuman, noTaskProblem, NO_TASK_NONE } from "../lib/voice/noTask";
import { isTaskless, tasklessError } from "../lib/taskless";
import { createTask, getTask, updateTask, SYSTEM_ACTOR } from "../lib/tasks";
import { getDb } from "../lib/db";
import { tasks } from "../lib/schema";
import { eq } from "drizzle-orm";

const VOICE = "ai:claude-code:voice";
const DAY = "2031-05-12";
const AT = new Date("2031-05-20T00:00:00Z");
const reset = () => getVoiceDb().run(sql`DELETE FROM voice_digests`);
const write = (text: string, kind = "day") => addDigest({ kind, period_start: DAY, text }, VOICE, AT);

test("印の行か「行は無し」の1行があれば通す", () => {
  for (const ok of [
    "話をした\n(タスク無し)会話で出た: 棚を作りたい",
    "話をした\n- (タスク無し) 会話で出た: 棚を作りたい\n・(タスク無し)もらった物: 柿",
    "話をした\n(タスク無し)の行は無し",
    "話をした\n- (タスク無し)の行は無し。",
    "話をした\n(タスク無し)の行はありません",
  ]) {
    assert.equal(noTaskProblem(ok), null, ok);
  }
});

test("印が無い・半端な印・両方ある・それだけの文は断り、書き直し方を返す", () => {
  for (const bad of [
    "話をした。持ち越した事: 棚を作りたい",
    "話をした\n持ち越した事(タスク無し): 棚を作りたい",
    // 全角のかっこ。拾う側は半角で探す
    "話をした\n\uff08タスク無し\uff09会話で出た: 棚を作りたい",
    "話をした\n(タスク無し)",
  ]) {
    const why = noTaskProblem(bad);
    assert.match(why ?? "", /印がありません/, bad);
    assert.ok(why!.includes("行の頭に「(タスク無し)」") && why!.includes(NO_TASK_NONE), "直し方が分かる");
  }
  assert.match(noTaskProblem("話をした\n(タスク無し)棚を作りたい\n(タスク無し)の行は無し") ?? "", /どちらかに/);
  assert.match(noTaskProblem(NO_TASK_NONE) ?? "", /まとめを書いて/);
});

test("保存: 1日のまとめだけを確かめる。断った時は、前に書いた物が残る", () => {
  reset();
  write("前に書いた物\n(タスク無し)の行は無し");
  assert.throws(() => write("印の無い書き直し"), /印がありません/);
  assert.equal(digestContext("day", DAY, AT).existing?.text, "前に書いた物\n(タスク無し)の行は無し");
  assert.ok(write("週のふり返り", "week"), "1週の振り返りに印は要らない");
  assert.ok(write("週の要点", "share"), "記録庫に渡す週の要点に印は要らない");
});

test("人間の画面には「行は無し」の1行を出さない。AI の材料には残す。印の行は両方に出す", () => {
  reset();
  write("話をした\n(タスク無し)の行は無し");
  assert.equal(dayDigestOf(DAY), "話をした");
  assert.deepEqual(listDigests().map((d) => d.text), ["話をした"]);
  assert.deepEqual(digestContext("week", DAY, AT).dayDigests.map((d) => d.text), ["話をした\n(タスク無し)の行は無し"], "付け忘れと見分けられる");
  write("話をした\n(タスク無し)会話で出た: 棚を作りたい");
  assert.equal(dayDigestOf(DAY), "話をした\n(タスク無し)会話で出た: 棚を作りたい");
  assert.equal(dayDigestOf("2031-05-13"), null);
  assert.equal(forHuman("前から印の無い文\n2行目"), "前から印の無い文\n2行目", "前に書いた物はそのまま");
});

test("MCP: 1日の材料に、書き方の決まりを添える。印の無いまとめは断る", async () => {
  reset();
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>>();
  registerVoiceTools({ registerTool: (name: string, _m: unknown, fn: never) => tools.set(name, fn) } as never, { actor: () => VOICE });
  const call = (name: string, args: Record<string, unknown>) => tools.get(name)!(args);
  const day = JSON.parse((await call("voice_digest_context", { kind: "day", period_start: DAY })).content[0].text);
  assert.deepEqual(day.rules, DAY_DIGEST_RULES);
  assert.equal("handoffs" in day, false, "止めた引き継ぎの空の欄を見せない");
  const week = JSON.parse((await call("voice_digest_context", { kind: "week", period_start: DAY })).content[0].text);
  assert.equal(week.rules, undefined);
  const bad = await call("voice_add_digest", { kind: "day", period_start: DAY, text: "印の無いまとめ" });
  assert.ok(bad.isError && /印がありません/.test(bad.content[0].text));
  const good = await call("voice_add_digest", { kind: "day", period_start: DAY, text: "話をした\n(タスク無し)の行は無し" });
  assert.ok(!good.isError, good.content[0].text);
});

test("名指し: タスクを読まない AI は断り、頼む先を返す", () => {
  for (const id of ["claude-code:voice", "claude-code:suggest", "claude-code:mail"]) {
    assert.ok(isTaskless(id));
    for (const actor of ["ai:claude-code:private", "human"] as const) {
      assert.throws(() => createTask({ title: "頼む", assigneeType: "ai", assigneeId: id }, actor), /タスクを読みません.*に頼んでください/, `${actor} → ${id}`);
    }
    assert.throws(() => createTask({ title: "頼む", assigneeType: "ai", assigneeId: ` ai:${id} ` }, "human"), /タスクを読みません/);
  }
  assert.match(tasklessError("claude-code:voice")!, /聞き取りAI.*claude-code:app-dev/);
  for (const id of ["claude-code:app-dev", "claude-code:voice-w1", "toString", "", null, undefined]) assert.equal(tasklessError(id), null, String(id));
});

test("名指し: 付け替えも断る。前から名指しの物は、ほかの欄を直せる", () => {
  const t = createTask({ title: "付け替え", assigneeType: "ai", assigneeId: "claude-code:app-dev" }, "human");
  assert.throws(() => updateTask(t.id, { assigneeId: "claude-code:voice" }, "human"), /タスクを読みません/);
  assert.equal(getTask(t.id)!.assigneeId, "claude-code:app-dev");
  getDb().update(tasks).set({ assigneeId: "claude-code:voice" }).where(eq(tasks.id, t.id)).run();
  assert.equal(updateTask(t.id, { title: "題名を直す", assigneeId: "claude-code:voice" }, "human")!.title, "題名を直す");
  assert.equal(updateTask(t.id, { assigneeId: "" }, "human")!.assigneeId, null);
});

test("名指し: 聞き取りAI が作った AI の担当の物は、自分でなく共有プールに置く", () => {
  assert.equal(createTask({ title: "誰かに頼む", assigneeType: "ai", steps: ["調べる"] }, VOICE).assigneeId, null);
  assert.equal(createTask({ title: "自分でやる", assigneeType: "ai" }, "ai:claude-code:private").assigneeId, "claude-code:private", "タスクを読む AI は今までどおり");
  const mine = createTask({ title: "人間の用事", assigneeType: "human", steps: ["窓口で出す"] }, VOICE);
  assert.equal(updateTask(mine.id, { assigneeType: "ai" }, "human")!.assigneeId, null, "人間が AI に渡しても、聞き取りAI の担当にしない");
  // 日課の次の回は、アプリが前の回の名指しを写す。断ると、前の回を完了にできない
  assert.equal(createTask({ title: "日課", assigneeType: "ai", assigneeId: "claude-code:voice" }, SYSTEM_ACTOR).assigneeId, "claude-code:voice");
});

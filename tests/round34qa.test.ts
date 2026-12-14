/**
 * 34回目の QA。今のテストが素通りしそうな判定を固定する(秘書の質問・段3の守り・直す札・秘書の札・AI が変えた物・引き継ぎ・並び)。
 * QA が作業場所で書き、tests/ に取り込んだ
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { createTask, getTask, updateTask, type Task } from "../lib/tasks";
import { addChangeProposal, applyChange, buildChange } from "../lib/chat/store";
import { runChatTool } from "../lib/chat/tools";
import { checkChatKey } from "../lib/chat/settings";
import { answerAsk, asksRoom, dismissAsk, proposeAsks, resumeAsks, stopAsksToday, visibleOpenAsks, ASK_ANSWER_MAX } from "../lib/clone/asks";
import { asksChainDue, asksDue } from "../lib/clone/run";
import { cloneAnswerRefusal } from "../lib/clone/guard";
import { draftTargets } from "../lib/clone/drafts";
import { askQuestion } from "../lib/questions";
import { orderRefusal, routeRefusal } from "../lib/chief/cards";
import { markAiChangesSeen, setAiChangeNote, AI_CHANGE_NOTE_MAX } from "../lib/aiChanges";
import { addHandoff, readHandoffs } from "../lib/voice/handoff";
import { sortHorizonGroup } from "../components/horizonOrder";

const iso = () => new Date().toISOString();
const conv = () => Number(getDb().get<{ id: number }>(sql`INSERT INTO chat_conversations (started_at, last_at) VALUES (${iso()}, ${iso()}) RETURNING id`)!.id);
const msg = (c: number) => Number(getDb().get<{ id: number }>(sql`INSERT INTO chat_messages (conversation_id, role, content, text, created_at) VALUES (${c}, 'assistant', '[]', 'x', ${iso()}) RETURNING id`)!.id);
const clearAsks = () => getDb().run(sql`DELETE FROM clone_asks`);
const ask = (text: string) => ({ text, why: "訳", options: ["A", "B"] });
const run = (satisfied: number | null, status = "ok", at = iso()) =>
  getDb().run(sql`INSERT INTO clone_runs (kind, trigger, status, started_at, finished_at, satisfied) VALUES ('asks', 'button', ${status}, ${at}, ${at}, ${satisfied})`);
const material = () =>
  getDb().run(sql`INSERT INTO clone_notes (text, why, status, source, created_by, created_at, updated_at) VALUES ('朝は重い物から', '試し', 'adopted', 'chat', 'human', ${iso()}, ${iso()})`);

// ---- 秘書からの質問(#1371) ----

test("答えていない質問は3つまで。4つ目は capped で外す", () => {
  clearAsks();
  resumeAsks();
  const o = proposeAsks([ask("問い一つ目です"), ask("問い二つ目です"), ask("問い三つ目です"), ask("問い四つ目です")], [], null);
  assert.equal(o.added.length, 3);
  assert.equal(o.capped, 1);
  assert.equal(asksRoom(), 0);
});

test("「今日はここまで」の日は、答えていない質問を窓に出さず、作れる数も0", () => {
  clearAsks();
  resumeAsks();
  proposeAsks([ask("止める日の問いです")], [], null);
  stopAsksToday();
  assert.deepEqual(visibleOpenAsks(), []);
  assert.equal(asksRoom(), 0);
  resumeAsks();
  assert.equal(visibleOpenAsks().length, 1);
});

test("「今は答えない」にした質問には、後から答えられない。答えの長さは300字まで", () => {
  clearAsks();
  resumeAsks();
  const [a, b] = proposeAsks([ask("閉じる問いです"), ask("長い答えの問いです")], [], null).added;
  dismissAsk(a.id);
  assert.throws(() => answerAsk(a.id, "A"), /今は答えない/);
  assert.throws(() => answerAsk(b.id, "あ".repeat(ASK_ANSWER_MAX + 1)), /300字/);
  assert.equal(answerAsk(b.id, "あ".repeat(ASK_ANSWER_MAX)).status, "answered");
});

test("続けて聞く鎖: 答えていない質問が残っていれば続けない。秘書が「まだ」でも", () => {
  clearAsks();
  resumeAsks();
  getDb().run(sql`DELETE FROM clone_runs`);
  run(0);
  proposeAsks([ask("残っている問いです")], [], null);
  assert.equal(asksChainDue(), false);
  clearAsks();
  assert.equal(asksChainDue(), true);
  stopAsksToday();
  assert.equal(asksChainDue(), false);
  resumeAsks();
});

test("毎時の質問の回: 答えていない質問があれば動かない", () => {
  clearAsks();
  resumeAsks();
  getDb().run(sql`DELETE FROM clone_runs`);
  material();
  assert.equal(asksDue(), true);
  proposeAsks([ask("毎時の前の問いです")], [], null);
  assert.equal(asksDue(), false);
  clearAsks();
});

// ---- 段3の守り(#1261・#1336) ----

test("段3: 本人だけ・書いて答える選択肢には、選択肢にあっても答えない", () => {
  assert.match(cloneAnswerRefusal({ text: "どちらの色にしますか", options: ["赤", "青"], humanOnly: true }, "赤") ?? "", /本人だけ/);
  assert.match(cloneAnswerRefusal({ text: "どちらの色にしますか", options: ["赤", "自由に書いて答える"] }, "自由に書いて答える") ?? "", /書いて答える/);
  assert.equal(cloneAnswerRefusal({ text: "どちらの色にしますか", options: ["赤", "青"] }, "赤"), null);
});

test("段2: 本人だけの質問には、下書きの的を作らない", () => {
  const t = createTask({ title: "本人だけの質問の物", assigneeType: "ai", assigneeId: "claude-code:app-dev", status: "todo" }, "human");
  const q = askQuestion(t.id, "これは本人だけに聞きます", ["A", "B"], "ai:claude-code:app-dev", { humanOnly: true });
  assert.equal(draftTargets(100).some((d) => d.target === "question" && d.id === q.id), false);
});

// ---- 直す札(#1161) ----

const changeCard = (t: Task, req: Record<string, unknown>) => {
  const c = conv();
  return addChangeProposal(c, msg(c), buildChange(t, { seq: t.seq!, ...req } as never));
};

test("直す札: 今と同じ値の欄は札に載せない", () => {
  const t = createTask({ title: "同じ値の物", status: "todo", dueDate: "2026-12-20" }, "human");
  const c = buildChange(t, { seq: t.seq!, due_date: "2026-12-20", title: "新しい題名" });
  assert.deepEqual(c.lines.map((l) => l.field), ["title"]);
});

test("直す札: 押し直しても二度は直さない(コメントも1つ)。外した札は押せない", () => {
  const t = createTask({ title: "押し直しの物", status: "todo" }, "human");
  const id = changeCard(t, { comment: "一言足す" });
  applyChange(id);
  applyChange(id);
  const n = getDb().get<{ n: number }>(sql`SELECT count(*) AS n FROM activity_log WHERE task_id = ${t.id} AND action = 'comment'`)!.n;
  assert.equal(n, 1);
  const t2 = createTask({ title: "外す札の物", status: "todo" }, "human");
  const id2 = changeCard(t2, { title: "外した後の題名" });
  getDb().run(sql`UPDATE chat_proposals SET dismissed_at = ${iso()} WHERE id = ${id2}`);
  assert.throws(() => applyChange(id2), /外した直す札/);
  assert.equal(getTask(t2.id)!.title, "外す札の物");
});

test("直す札: 当てた札と同じ中身は、出し直せる(まだ押していない札だけと重ねる)", async () => {
  const t = createTask({ title: "出し直しの物", status: "todo" }, "human");
  const c = conv();
  const r1 = await runChatTool("propose_change", { seq: t.seq, comment: "同じ一言" }, { conversationId: c });
  const id = addChangeProposal(c, msg(c), r1.change!);
  const r2 = await runChatTool("propose_change", { seq: t.seq, comment: "同じ一言" }, { conversationId: c });
  assert.equal(r2.isError, true);
  applyChange(id);
  const r3 = await runChatTool("propose_change", { seq: t.seq, comment: "同じ一言" }, { conversationId: c });
  assert.equal(r3.isError, false);
});

// ---- 秘書の札(#1348) ----

test("振り分け: AI が作業中の物は渡さない。順番: 人間の担当の物は変えない", () => {
  const t = createTask({ title: "作業中の名指しなし", assigneeType: "ai", status: "todo" }, "human");
  getDb().run(sql`UPDATE tasks SET claimed_by = 'ai:claude-code:app-dev', claimed_at = ${iso()} WHERE id = ${t.id}`);
  assert.equal(routeRefusal(getTask(t.id)), "AI が作業中です");
  const h = createTask({ title: "人間の順番の物", status: "todo" }, "human");
  assert.match(orderRefusal(h) ?? "", /人間の担当/);
});

// ---- AI が変えた物(#1227) ----

test("AI が変えた物: 一言は300字まで。無い key の「見た」は数えない", () => {
  const t = createTask({ title: "人間の物", status: "todo" }, "human");
  updateTask(t.id, { dueDate: "2026-12-24" }, "ai:claude-code:app-dev");
  const key = getDb().get<{ id: number }>(sql`SELECT id FROM ai_changes WHERE task_id = ${t.id} ORDER BY id DESC LIMIT 1`);
  assert.ok(key, "AI の変更が記録される");
  const k = `c:${key!.id}`;
  assert.throws(() => setAiChangeNote(k, "あ".repeat(AI_CHANGE_NOTE_MAX + 1)), /300字/);
  assert.equal(setAiChangeNote(k, "あ".repeat(AI_CHANGE_NOTE_MAX))?.note?.length, AI_CHANGE_NOTE_MAX);
  assert.equal(markAiChangesSeen([k, "c:999999", "a:999999"]), 1);
});

// ---- 引き継ぎ(#1202) ----

test("引き継ぎ: 聞き取りAIが読み直しても、宛先の AI の「読んだ」は付かない", () => {
  const day = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
  addHandoff({ day, area: "dev", text: "画面の使いにくい所が会話で出た" }, "ai:claude-code:voice");
  const v = readHandoffs("ai:claude-code:voice", { area: "dev" });
  assert.equal(v.handoffs[0].unread, true);
  const own = readHandoffs("ai:claude-code:app-dev", {});
  assert.equal(own.handoffs[0].unread, true);
  assert.equal(readHandoffs("ai:claude-code:app-dev", {}).handoffs[0].unread, false);
  assert.throws(() => readHandoffs("ai:claude-code:review", {}), /自分宛て/);
});

// ---- 鍵の形 ----

test("秘書の鍵: sk-ant- の後が20字に満たない物は断る", () => {
  assert.throws(() => checkChatKey("sk-ant-short"), /sk-ant-/);
  assert.equal(checkChatKey(" sk-ant-api03-" + "x".repeat(20) + " "), "sk-ant-api03-" + "x".repeat(20));
});

// ---- ホームの並び(#1383) ----

test("ホームの日付なしの欄: 優先度が先。AI の担当でも P0 は人間の P2 より上", () => {
  const base = { status: "todo", createdAt: "2026-12-01T00:00:00Z", scheduledDate: null, dueDate: null, timeBlockStart: null } as const;
  const list = [
    { ...base, id: "h", priority: 2, assigneeType: "human" },
    { ...base, id: "a", priority: 0, assigneeType: "ai" },
  ] as never[];
  assert.deepEqual(sortHorizonGroup("anytime", list).map((t: { id: string }) => t.id), ["a", "h"]);
  assert.deepEqual(sortHorizonGroup("week", list).map((t: { id: string }) => t.id), ["a", "h"]);
});

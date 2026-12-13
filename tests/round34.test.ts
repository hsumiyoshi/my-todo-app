// 34回目のレビューで直した事のテスト
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { createTask, getTask } from "../lib/tasks";
import { sessionView } from "../lib/aiView";
import { addChangeProposal, applyChange, chatView } from "../lib/chat/store";
import { runChatTurn, setChatModelForTest, type ChatEvent, type ModelCall, type ModelReply } from "../lib/chat/turn";

const USAGE = { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0 };
const reply = (content: unknown[], stop: string = "end_turn"): ModelReply => ({ content, stop_reason: stop, model: "claude-opus-5-5", usage: USAGE });
const text = (t: string) => ({ type: "text", text: t, citations: null });
const use = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input });
function script(replies: ModelReply[]): ModelCall {
  let i = 0;
  return async () => replies[Math.min(i++, replies.length - 1)];
}
function reset() {
  const db = getDb();
  for (const t of ["chat_messages", "chat_proposals", "chat_conversations", "chat_usage", "chat_settings"]) db.run(sql.raw(`DELETE FROM ${t}`));
  setChatModelForTest(null);
}
/** 秘書に直す札を出させ、出た札を順に返す */
async function changeCards(inputs: Record<string, unknown>[]) {
  setChatModelForTest(script([reply(inputs.map((x, i) => use(`c${i}`, "propose_change", x)), "tool_use"), reply([text("札を出しました")])]));
  const events: ChatEvent[] = [];
  await runChatTurn("直して", (e) => events.push(e));
  const cards = chatView().conversation!.items.filter((i) => i.kind === "change");
  assert.equal(cards.length, inputs.length, JSON.stringify(events.filter((e) => e.type === "error")));
  return cards;
}

// ---- 直す札で AI に渡す(達人の高。送って AI に渡すと同じく、Inbox と Backlog は Todo へ移す) ----

test("34回目 直す札で担当を AI にすると、Inbox と Backlog のタスクは Todo へ移り、AI が受け取る一覧に出る", async () => {
  reset();
  const inbox = createTask({ title: "R34 Inbox の物を AI に渡す", status: "inbox" }, "human");
  const backlog = createTask({ title: "R34 Backlog の物を AI に渡す", status: "backlog" }, "human");
  const cards = await changeCards([
    { seq: inbox.seq, assignee: "business" },
    { seq: backlog.seq, assignee: "business" },
  ]);
  const shown = (c: (typeof cards)[number]) => (c.kind === "change" ? c.lines.map((l) => `${l.label}:${l.fromText}→${l.toText}`) : []);
  assert.deepEqual(shown(cards[0]), ["担当:あなた→事業AI", "状態:Inbox→Todo"], "Todo へ移す事を札に見せる");
  assert.deepEqual(shown(cards[1]), ["担当:あなた→事業AI", "状態:Backlog→Todo"]);
  for (const c of cards) applyChange(c.id);
  const a = getTask(inbox.id)!;
  const b = getTask(backlog.id)!;
  assert.equal(a.status, "todo", "Inbox のままだと、AI は拾わない");
  assert.equal(a.assigneeType, "ai");
  assert.equal(a.assigneeId, "claude-code:haruki");
  assert.equal(b.status, "todo", "Backlog も Todo へ移す");
  const seqs = sessionView("ai:claude-code:haruki").buckets.delegatedTodo.map((t) => t.seq);
  assert.ok(seqs.includes(inbox.seq) && seqs.includes(backlog.seq), `AI が受け取る一覧に出る: ${JSON.stringify(seqs)}`);
});

test("34回目 直す札が状態も決めている時は札のとおり。動いている物と、人間に戻す時は、状態を変えない", async () => {
  reset();
  const keep = createTask({ title: "R34 Backlog のまま AI の担当にする", status: "inbox" }, "human");
  const doing = createTask({ title: "R34 作業中の物を AI に渡す", status: "doing" }, "human");
  const back = createTask({ title: "R34 AI の Inbox を人間に戻す", status: "inbox", assigneeType: "ai", assigneeId: "claude-code:haruki" }, "human");
  const cards = await changeCards([
    { seq: keep.seq, assignee: "business", status: "backlog" },
    { seq: doing.seq, assignee: "business" },
    { seq: back.seq, assignee: "human" },
  ]);
  const shown = cards.map((c) => (c.kind === "change" ? c.lines.map((l) => l.label) : []));
  assert.deepEqual(shown, [["状態", "担当"], ["担当"], ["担当"]], "札が決めた状態・作業中・人間に戻す札には、Todo へ移す行を足さない");
  for (const c of cards) applyChange(c.id);
  assert.equal(getTask(keep.id)!.status, "backlog", "札が決めた状態にする");
  assert.equal(getTask(keep.id)!.assigneeType, "ai");
  assert.equal(getTask(doing.id)!.status, "doing", "作業中は Todo へ戻さない");
  assert.equal(getTask(back.id)!.status, "inbox", "人間に戻す時は、Inbox のまま");
  assert.equal(getTask(back.id)!.assigneeType, "human");
});

test("34回目 Todo へ移す行の無い前の札でも、押した時に Inbox を Todo へ移す(出し直す前に残っていた札)", async () => {
  reset();
  const first = createTask({ title: "R34 話を作るための物", status: "todo" }, "human");
  await changeCards([{ seq: first.seq, title: "R34 話を作るための物(直した)" }]);
  const at = getDb().get<{ conversation_id: number; message_id: number }>(sql`SELECT conversation_id, message_id FROM chat_proposals LIMIT 1`)!;
  const t = createTask({ title: "R34 前の札で AI に渡す", status: "inbox" }, "human");
  const id = addChangeProposal(at.conversation_id, at.message_id, {
    taskId: t.id,
    seq: t.seq ?? 0,
    title: t.title,
    lines: [{ field: "assignee", label: "担当", from: "human", to: "dev", fromText: "あなた", toText: "開発AI" }],
    comment: null,
  });
  const after = applyChange(id);
  assert.equal(after.status, "todo");
  assert.equal(after.assigneeId, "claude-code:app-dev");
});

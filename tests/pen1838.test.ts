/**
 * #1838: 秘書が札で書き、人間が押して足したコメントに、「秘書」の印を付ける。
 * 記録の書き手は人間のまま(担当の AI には、今までどおり人間の頼みとして届く)。変えるのは、出す名前と、AI が読む文だけ。題名は作り物
 */
import "./setup";
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { POST as mcp } from "../app/api/mcp/route";
import { writerInfo } from "../components/types";
import { aiFeedColumn } from "../lib/aiFeed";
import { unreadHumanComments } from "../lib/aiReads";
import { sessionView } from "../lib/aiView";
import { buildBriefing } from "../lib/briefing";
import { addChangeProposal, applyChange, conversationForTurn } from "../lib/chat/store";
import { CHAT_TOOLS, runChatTool } from "../lib/chat/tools";
import { getComments } from "../lib/clone/tools";
import { getDb, penOldComments } from "../lib/db";
import { penForAi, penForSelf, penOf, SECRETARY_PEN, textForAi } from "../lib/pen";
import { replyFrom, writeHumanComment } from "../lib/reach";
import { addComment, claimTask, completeTask, createTask, getTask, getTaskActivity, reviewTask, updateTask, type Task } from "../lib/tasks";

const PEN_FOR_AI = penForAi({ pen: SECRETARY_PEN })!;
const PEN_FOR_SELF = penForSelf({ pen: SECRETARY_PEN })!;
const BIZ = "claude-code:haruki";
const AI = `ai:${BIZ}` as const;
const WORDS = "棚の板は、2枚にしてください";
const MARKED = `【秘書が書き、人間が押して送った】${WORDS}`;

beforeEach(() => {
  for (const t of ["ai_reads", "chat_proposals", "chat_messages", "chat_conversations", "questions", "activity_log", "tasks"]) getDb().run(sql.raw(`DELETE FROM ${t}`));
});

const mk = (extra: Record<string, unknown> = {}): Task => createTask({ title: "棚を作る", status: "todo", assigneeType: "ai", assigneeId: BIZ, ...extra }, "human");
/** 秘書が直す札を出し、人間が押す */
async function press(t: Task, comment: string, extra: Record<string, unknown> = {}): Promise<Task> {
  const conv = conversationForTurn(new Date(), "h", { tokens: 0, bytes: 0 });
  const out = await runChatTool("propose_change", { seq: t.seq, comment, ...extra }, { conversationId: conv.id });
  assert.ok(out.change, out.content);
  return applyChange(addChangeProposal(conv.id, 0, out.change!));
}
const last = (id: string) => getTaskActivity(id).find((a) => a.action === "comment")!;
const waiting = (id: string) => sessionView(AI).buckets.needsResponse.find((v) => v.id === id);

test("札から足したコメントは、書き手は人間のまま、秘書の印が付く。自分で書いた物には付かない", async () => {
  const t = mk();
  await press(t, WORDS);
  assert.equal(last(t.id).actor, "human");
  assert.deepEqual(JSON.parse(last(t.id).detail!), { text: WORDS, pen: SECRETARY_PEN });
  writeHumanComment(getTask(t.id)!, "自分で書いた");
  assert.deepEqual(JSON.parse(last(t.id).detail!), { text: "自分で書いた" });
  // 印は、人間の記録にだけ付く
  addComment(t.id, "AI の文", AI, undefined, { pen: SECRETARY_PEN });
  assert.equal(penOf(last(t.id).detail), null);
});

test("画面の名前: 秘書の呼び名と「あなたが押した」。自分で書いた物は「自分」", async () => {
  const t = mk();
  await press(t, WORDS);
  assert.deepEqual(writerInfo(last(t.id), "ふくろう"), { kind: "system", label: "ふくろう", mark: "あなたが押した" });
  assert.deepEqual(writerInfo(last(t.id)).label, "秘書");
  assert.deepEqual(writerInfo({ actor: "human", detail: JSON.stringify({ text: "x" }) }, "ふくろう"), { kind: "human", label: "自分", mark: null });
  assert.deepEqual(["壊れた", null, undefined, "null", { pen: "だれか" }, { pen: "toString" }].map(penOf), [null, null, null, null, null, null]);
  // AI の画面のやりとりにも、印を渡す。並びは人間の側のまま
  const msgs = aiFeedColumn(BIZ, "事業AI").threads.find((x) => x.task.id === t.id)!.messages;
  assert.deepEqual(msgs.filter((m) => m.kind === "comment").map((m) => [m.actor, m.text, m.penned]), [["human", WORDS, SECRETARY_PEN]]);
  writeHumanComment(getTask(t.id)!, "自分で書いた");
  const own = aiFeedColumn(BIZ, "事業AI").threads.find((x) => x.task.id === t.id)!.messages.at(-1)!;
  assert.deepEqual([own.text, "penned" in own], ["自分で書いた", false]);
});

test("担当の AI には、今までどおり返事を待つコメントとして届く。文の頭で、秘書が書いた事が分かる", async () => {
  const t = mk();
  await press(t, WORDS);
  const row = waiting(t.id)!;
  assert.deepEqual([row.detail?.comment, row.detail?.comments, row.detail?.commentCount, row.detail?.canStart], [MARKED, [MARKED], 1, true]);
  assert.deepEqual(replyFrom(getTask(t.id)!).map((w) => w.ai), [BIZ], "人間の画面にも「返事待ち」と出る");
  assert.deepEqual(unreadHumanComments(t.id, AI).map((c) => c.text), [MARKED], "読まずに書くのを断る守りも、同じに働く");
  assert.match(buildBriefing(t.id)!.markdown, new RegExp(`\\[${PEN_FOR_AI.replace(/[()]/g, "\\$&")}\\]`));
  addComment(t.id, "2枚にします", AI);
  assert.equal(waiting(t.id), undefined, "AI が返したら消える");
  assert.deepEqual([textForAi("壊れた"), textForAi({ text: "そのまま" }), textForAi(null)], ["", "そのまま", ""]);
});

test("get_task の履歴でも、だれが書いたかが分かる。人間が自分で書いた物には添えない", async () => {
  const t = mk();
  await press(t, WORDS);
  writeHumanComment(getTask(t.id)!, "自分で書いた");
  process.env.API_TOKEN = "pen-token";
  try {
    const res = await mcp(
      new NextRequest("http://localhost/api/mcp", {
        method: "POST",
        headers: { authorization: "Bearer pen-token", "x-actor-id": BIZ, "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_task", arguments: { id: t.id } } }),
      })
    );
    const raw = await res.text();
    const { content } = JSON.parse(raw.startsWith("{") ? raw : /^data: (.*)$/m.exec(raw)![1]).result as { content: { text: string }[] };
    const { activity } = JSON.parse(content[0].text) as { activity: { action: string; actor: string; writtenBy?: string }[] };
    assert.deepEqual(activity.filter((a) => a.action === "comment").map((a) => [a.actor, a.writtenBy]), [["human", undefined], ["human", PEN_FOR_AI]]);
  } finally {
    delete process.env.API_TOKEN;
  }
});

test("作業中・人間の担当・差し戻しでも、同じ所に届く", async () => {
  const doing = mk({ title: "塗る" });
  claimTask(doing.id, AI);
  updateTask(doing.id, { status: "doing" }, AI);
  await press(doing, WORDS);
  assert.equal(sessionView(AI).buckets.inProgress.find((v) => v.id === doing.id)?.detail?.humanComment, MARKED);
  // 返さずに報告したら、読んでいない指示として知らせる
  assert.equal(completeTask(doing.id, "塗った", AI)!.unreadHumanComment, MARKED);
  reviewTask(doing.id, "reject", "もう一度", "human");
  assert.deepEqual(sessionView(AI).buckets.rejected.find((v) => v.id === doing.id)?.detail?.unansweredInstructions, [MARKED]);

  // 人間の担当のタスクで、AI の話に続けて書いた物(#1777)
  const mine = createTask({ title: "店に行く", status: "todo", assigneeType: "human" }, AI);
  addComment(mine.id, "どの店にしますか", AI);
  await press(mine, WORDS);
  assert.equal(JSON.parse(last(mine.id).detail!).to, BIZ);
  assert.equal(penOf(last(mine.id).detail), SECRETARY_PEN);
  assert.deepEqual([waiting(mine.id)?.detail?.comment, waiting(mine.id)?.detail?.sentByHuman], [MARKED, true]);
});

test("人間の言葉を学ぶ所には、秘書が書いた文を入れない。秘書が読むタスクの中身では、自分が書いた物と分かる", async () => {
  const t = mk();
  await press(t, WORDS);
  addComment(t.id, "これは私の言葉", "human");
  const seen = getComments({ days: 1 });
  assert.match(seen, /これは私の言葉/);
  assert.doesNotMatch(seen, /棚の板/);
  assert.match(seen, /1件/);
  const read = (await runChatTool("get_task", { seq: t.seq }, {})).content;
  assert.match(read, new RegExp(`${PEN_FOR_SELF.replace(/[()]/g, "\\$&")}: ${WORDS}`));
  assert.match(read, /人間: これは私の言葉/);
});

test("前の分: 押した時刻に、同じ文の人間のコメントが1つだけある物に、印を付ける。はっきりしない物は変えない", () => {
  const db = getDb();
  const at = (s: number) => new Date(Date.UTC(2031, 0, 5, 3, 0, s)).toISOString();
  const t = mk();
  const card = (text: string | null, applied: string | null, kind = "update") =>
    db.run(sql`INSERT INTO chat_proposals (conversation_id, message_id, title, description, assignee, kind, target_task_id, applied_at, created_at) VALUES (1, 0, 'x', ${text}, 'human', ${kind}, ${t.id}, ${applied}, ${at(0)})`);
  const log = (text: string, when: string, actor = "human", extra: Record<string, unknown> = {}) =>
    db.run(sql`INSERT INTO activity_log (task_id, actor, action, detail, created_at) VALUES (${t.id}, ${actor}, 'comment', ${JSON.stringify({ text, ...extra })}, ${when})`);
  card(" 印が付く ", at(10));
  log("印が付く", at(10), "human", { to: BIZ });
  card("離れている", at(20));
  log("離れている", at(26));
  card("二つある", at(30));
  log("二つある", at(30));
  log("二つある", at(31));
  card("押していない", null);
  log("押していない", at(40));
  card("AI の物", at(45));
  log("AI の物", at(45), AI);
  card("種類の付いた物", at(50));
  log("種類の付いた物", at(50), "human", { kind: "answer" });
  card("新しいタスクの説明", at(55), "create");
  log("新しいタスクの説明", at(55));
  card("  ", at(57));
  card("時刻が壊れている", "いつか");
  const raw = new Database(process.env.DATABASE_PATH!);
  assert.equal(penOldComments(raw), 1);
  raw.close();
  const penned = getTaskActivity(t.id).filter((a) => penOf(a.detail));
  assert.deepEqual(penned.map((a) => JSON.parse(a.detail!)), [{ text: "印が付く", to: BIZ, pen: SECRETARY_PEN }]);
});

test("道具の説明は、秘書の名前で残る事を書く", () => {
  const change = CHAT_TOOLS.find((x) => x.name === "propose_change")!;
  assert.match(JSON.stringify(change.input_schema), /あなたの名前で残り、担当の AI には、人間が押して認めた頼みとして届く/);
  assert.doesNotMatch(JSON.stringify(CHAT_TOOLS), /人間のコメントとして残る/);
});

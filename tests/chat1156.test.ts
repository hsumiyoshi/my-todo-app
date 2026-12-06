/**
 * 受付のチャット(#1156)。人間は「AI の画面でチャット形式でぼんぼんタスクを切りたい」と書き、
 * 相手は受付1人・Claude API の Opus 5.5・月200ドルまで、と決めた(質問560・561)。
 * Claude API は偽のモデル(setChatModelForTest)で受ける。本物には送らない
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { addComment, createTask, getTask } from "../lib/tasks";
import { costOf, monthSpend, priceOf, recordUsage, TURN_RESERVE_USD } from "../lib/chat/cost";
import { chatApiKey, chatKeyInfo, checkChatKey, clearChatKey, scrubChatSecrets, setChatKey } from "../lib/chat/settings";
import {
  apiMessages,
  chatView,
  closeConversation,
  conversationForTurn,
  dismissProposal,
  IDLE_HOURS,
  MAX_CONTEXT_TOKENS,
  openConversation,
  taskFromLine,
  taskFromProposal,
} from "../lib/chat/store";
import { CHAT_TOOLS, runChatTool } from "../lib/chat/tools";
import { CHAT_SYSTEM } from "../lib/chat/prompt";
import Anthropic from "@anthropic-ai/sdk";
import {
  ChatBusyError,
  ChatStoppedError,
  echoable,
  friendlyError,
  WORKSPACE_KEY_HELP,
  liveTurn,
  MAX_CALLS,
  nowLabel,
  runChatTurn,
  setChatModelForTest,
  type ChatEvent,
  type ModelCall,
  type ModelReply,
} from "../lib/chat/turn";

const USAGE = { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0 };
const reply = (content: unknown[], stop: string = "end_turn"): ModelReply => ({ content, stop_reason: stop, model: "claude-opus-5-5", usage: USAGE });
const text = (t: string) => ({ type: "text", text: t, citations: null });
const thinking = { type: "thinking", thinking: "", signature: "sig-1" };
const use = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input });

/** 決めた返事を順に返す偽のモデル。送られた形を残す */
function script(replies: (ModelReply | Error)[]): { call: ModelCall; sent: Record<string, unknown>[] } {
  const sent: Record<string, unknown>[] = [];
  let i = 0;
  const call: ModelCall = async (params, on) => {
    sent.push(JSON.parse(JSON.stringify(params)));
    const r = replies[Math.min(i++, replies.length - 1)];
    if (r instanceof Error) throw r;
    for (const b of r.content) if ((b as { type: string }).type === "text") on.text((b as { text: string }).text);
    for (const b of r.content) if ((b as { type: string }).type === "tool_use") on.tool((b as { name: string }).name);
    return r;
  };
  return { call, sent };
}

async function turn(t: string, now?: Date): Promise<ChatEvent[]> {
  const events: ChatEvent[] = [];
  await runChatTurn(t, (e) => events.push(e), now);
  return events;
}

function reset() {
  const db = getDb();
  for (const t of ["chat_messages", "chat_proposals", "chat_conversations", "chat_usage", "chat_settings"]) db.run(sql.raw(`DELETE FROM ${t}`));
  setChatModelForTest(null);
}

// ---- 費用 ----

test("費用: Opus 5.5 は 入力4・出力20・読む0.2・書く5 ドル/100万。日付の付いた名前も同じ料金。知らないモデルは高い方で数える", () => {
  assert.deepEqual(priceOf("claude-opus-5-5"), { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 });
  assert.equal(priceOf("claude-opus-5-5-20261201").input, 4);
  assert.equal(priceOf("claude-opus-5").input, 5, "代わりのモデル(Opus 5)");
  assert.equal(priceOf("claude-opus-5-20260801").input, 5);
  assert.equal(priceOf("claude-unknown").output, 25);
  assert.equal(priceOf(null).output, 25);
  const one = costOf({ input_tokens: 1_000_000, output_tokens: 1_000_000, cache_read_input_tokens: 1_000_000, cache_creation_input_tokens: 1_000_000 }, "claude-opus-5-5", "claude-opus-5-5");
  assert.equal(Math.round(one.usd * 100) / 100, 29.2);
  assert.deepEqual(one.tokens, { input: 1_000_000, output: 1_000_000, cacheRead: 1_000_000, cacheWrite: 1_000_000 });
});

test("費用: 代わりのモデルが動いた時は、試した回ごとに、そのモデルの料金で足す(上の量は返事を作った回だけのため)", () => {
  const c = costOf(
    {
      input_tokens: 1_000_000,
      output_tokens: 0,
      iterations: [
        { model: null, input_tokens: 1_000_000, output_tokens: 0 },
        { model: "claude-opus-5", input_tokens: 1_000_000, output_tokens: 0 },
      ],
    },
    "claude-opus-5-5",
    "claude-opus-5"
  );
  assert.equal(c.usd, 9, "Opus 5.5 の 4ドル + Opus 5 の 5ドル");
  assert.equal(c.tokens.input, 2_000_000);
});

test("月の合計: 今月の分だけ数える。上限から1回分の見込みを引いた所で止める", () => {
  reset();
  const now = new Date(2026, 11, 15, 12);
  recordUsage({ at: new Date(2026, 10, 30, 23).toISOString(), conversationId: null, model: "claude-opus-5-5", tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, usd: 150 });
  recordUsage({ at: new Date(2026, 11, 1, 0, 1).toISOString(), conversationId: null, model: "claude-opus-5-5", tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, usd: 10 });
  let s = monthSpend(now);
  assert.equal(s.usd, 10);
  assert.equal(s.cap, 200);
  assert.equal(s.calls, 1);
  assert.equal(s.stopped, false);
  recordUsage({ at: now.toISOString(), conversationId: null, model: "x", tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, usd: 200 - 10 - TURN_RESERVE_USD });
  s = monthSpend(now);
  assert.equal(s.stopped, false, "ちょうど見込みの分が残る");
  recordUsage({ at: now.toISOString(), conversationId: null, model: "x", tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, usd: 0.01 });
  assert.equal(monthSpend(now).stopped, true);
});

// ---- 鍵 ----

test("鍵: sk-ant- で始まる物だけ受ける。本番の設定(環境変数)があればそちらを使う。鍵の文字は返さない", () => {
  reset();
  assert.throws(() => checkChatKey(""), /貼って/);
  assert.throws(() => checkChatKey("omi_dev_abcdefghijklmnopqrstuvwxyz"), /sk-ant-/);
  assert.throws(() => checkChatKey("sk-ant-short"), /sk-ant-/);
  const prev = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  try {
    assert.equal(chatApiKey(), null);
    const info = setChatKey("  sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123  ", new Date("2026-12-06T12:00:00Z"));
    assert.deepEqual(info, { set: true, source: "screen", setAt: "2026-12-06T12:00:00.000Z" });
    assert.equal(chatApiKey(), "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123");
    assert.ok(!JSON.stringify(chatKeyInfo()).includes("sk-ant"), "鍵の文字を返さない");
    process.env.ANTHROPIC_API_KEY = "sk-ant-env-0000000000000000000000";
    assert.equal(chatKeyInfo().source, "env");
    assert.equal(chatApiKey(), "sk-ant-env-0000000000000000000000");
    delete process.env.ANTHROPIC_API_KEY;
    assert.deepEqual(clearChatKey(), { set: false, source: null, setAt: null });
  } finally {
    if (prev === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = prev;
  }
});

test("バックアップの写し: 受付の鍵を消し、鍵の文字がファイルのどこにも残らない", () => {
  reset();
  setChatKey("sk-ant-api03-backupsecretbackupsecret0099");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-scrub-"));
  const file = path.join(dir, "copy.db");
  try {
    getDb().run(sql.raw(`VACUUM INTO '${file}'`));
    assert.ok(fs.readFileSync(file).includes("backupsecretbackupsecret0099"), "写した直後は入っている(確かめの前提)");
    scrubChatSecrets(file);
    const db = new Database(file);
    assert.equal((db.prepare("SELECT count(*) AS n FROM chat_settings").get() as { n: number }).n, 0);
    db.close();
    assert.ok(!fs.readFileSync(file).includes("backupsecretbackupsecret0099"), "消した行の跡も残らない");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    clearChatKey();
  }
});

test("鍵が無い時は、話しかけを受けず、何も残さない", async () => {
  reset();
  const prev = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  try {
    await assert.rejects(turn("こんにちは"), ChatStoppedError);
    assert.equal(openConversation(), null);
  } finally {
    if (prev !== undefined) process.env.ANTHROPIC_API_KEY = prev;
  }
});

// ---- 1回の話しかけ ----

test("話しかけ: 人間の発言の頭に【アプリ】の今の日時を付けて送る。決まり・モデル・考える量・代わりのモデル・キャッシュを付ける", async () => {
  reset();
  const s = script([reply([thinking, text("はい。何を進めますか?")])]);
  setChatModelForTest(s.call);
  const now = new Date("2026-12-06T12:30:00Z");
  const events = await turn("今日やる事を整理したい", now);
  assert.deepEqual(
    events.map((e) => e.type),
    ["start", "delta", "done"]
  );
  const p = s.sent[0] as Record<string, unknown> & { messages: { role: string; content: { text: string }[] }[]; system: { text: string; cache_control: unknown }[]; tools: { name: string }[] };
  assert.equal(p.model, "claude-opus-5-5");
  assert.equal(p.fallbacks, "default");
  assert.deepEqual(p.betas, ["server-side-fallback-2026-07-01", "thinking-binding-controls-2026-08-01"]);
  assert.deepEqual(p.thinking, { type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } });
  assert.deepEqual(p.output_config, { effort: "medium" });
  assert.deepEqual(p.cache_control, { type: "ephemeral" });
  assert.equal(p.system[0].text, CHAT_SYSTEM);
  assert.deepEqual(p.system[0].cache_control, { type: "ephemeral" });
  assert.equal("tool_choice" in p, false, "Opus 5.5 は道具の強制を断る(auto のまま)");
  assert.deepEqual(
    p.tools.map((t) => t.name),
    ["get_task", "propose_task", "search_tasks"],
    "名前の順(毎回同じ並び)"
  );
  assert.equal(p.messages.length, 1);
  assert.equal(p.messages[0].content[0].text, "【アプリ】今は 2026-12-06(日) 21:30 です。");
  assert.equal(p.messages[0].content[1].text, "今日やる事を整理したい");
  // 残った発言と画面
  const v = chatView();
  assert.deepEqual(
    v.conversation!.items.map((i) => [i.kind, "text" in i ? i.text : ""]),
    [
      ["human", "今日やる事を整理したい"],
      ["ai", "はい。何を進めますか?"],
    ]
  );
  // 考えた跡は、そのまま送り返す
  const msgs = apiMessages(v.conversation!.id);
  assert.deepEqual(msgs[1], { role: "assistant", content: [thinking, text("はい。何を進めますか?")] });
  assert.equal(liveTurn(), null, "終われば、書いている途中の印は消える");
  assert.equal(monthSpend().calls, 1);
});

test("決まり文に、持ち主の名前と、名前の入った AI のセッション名を入れない(API へ送るため)", () => {
  assert.ok(!/haruki|ハルキ/i.test(CHAT_SYSTEM));
  assert.ok(!/haruki|ハルキ/i.test(JSON.stringify(CHAT_TOOLS)));
});

test("今の日時は日本時間で書く(サーバーの時刻帯によらない)", () => {
  assert.equal(nowLabel(new Date("2026-12-06T15:05:00Z")), "2026-12-07(月) 00:05");
});

test("道具: 札を出す → 道具の結果を返す → 続きの返事。札は返事の後に並び、発言は足すだけ", async () => {
  reset();
  const s = script([
    reply([thinking, text("札を出します。"), use("tu_1", "propose_task", { title: "歯医者を予約する", assignee: "human", scheduled_date: "2026-12-08" })], "tool_use"),
    reply([text("押すとタスクになります。")]),
  ]);
  setChatModelForTest(s.call);
  const events = await turn("月曜に歯医者の予約を入れたい");
  assert.deepEqual(
    events.map((e) => e.type),
    ["start", "delta", "tool", "proposal", "delta", "delta", "done"]
  );
  const second = s.sent[1] as { messages: { role: string; content: Record<string, unknown>[] }[] };
  assert.equal(second.messages.length, 3);
  assert.equal(second.messages[1].role, "assistant");
  assert.equal(second.messages[2].role, "user");
  assert.equal(second.messages[2].content[0].type, "tool_result");
  assert.equal(second.messages[2].content[0].tool_use_id, "tu_1");
  assert.match(String(second.messages[2].content[0].content), /札を出しました.*まだタスクではありません/);
  // 前の呼び出しの並びは、そのまま頭に残る(書き換えない)
  assert.deepEqual(second.messages[0], (s.sent[0] as { messages: unknown[] }).messages[0]);
  const items = chatView().conversation!.items;
  assert.deepEqual(
    items.map((i) => i.kind),
    ["human", "ai", "proposal", "ai"]
  );
  const card = items[2] as Extract<(typeof items)[number], { kind: "proposal" }>;
  assert.equal(card.title, "歯医者を予約する");
  assert.equal(card.assigneeLabel, "あなた");
  assert.equal(card.scheduledDate, "2026-12-08");
  assert.equal(card.task, null);
});

test("道具: 決まりと違う入力は、札を出さずに訳を返す(is_error)", async () => {
  reset();
  const s = script([
    reply([use("tu_x", "propose_task", { title: "  ", assignee: "human" }), use("tu_y", "propose_task", { title: "担当が違う", assignee: "boss" })], "tool_use"),
    reply([text("直します")]),
  ]);
  setChatModelForTest(s.call);
  await turn("何か");
  const rs = (s.sent[1] as { messages: { content: Record<string, unknown>[] }[] }).messages[2].content;
  assert.deepEqual(
    rs.map((r) => [r.tool_use_id, r.is_error]),
    [
      ["tu_x", true],
      ["tu_y", true],
    ],
    "空の題名も、知らない担当も断る"
  );
  assert.equal(getDb().get<{ n: number }>(sql`SELECT count(*) AS n FROM chat_proposals`)!.n, 0);
});

test("札をタスクにする: 人間の分は Inbox(日付があれば Todo)、AI の分はその AI への Todo。押し直しても同じタスク", async () => {
  reset();
  const s = script([
    reply(
      [
        use("a", "propose_task", { title: "牛乳を買う", assignee: "human" }),
        use("b", "propose_task", { title: "競合を調べる", description: "3社を比べる", assignee: "business", due_date: "2026-12-20" }),
        use("c", "propose_task", { title: "要らない札", assignee: "dev" }),
        use("d", "propose_task", { title: "役所に行く", assignee: "human", scheduled_date: "2026-12-09" }),
      ],
      "tool_use"
    ),
    reply([text("3枚出しました")]),
  ]);
  setChatModelForTest(s.call);
  await turn("まとめて頼む");
  const cards = chatView().conversation!.items.filter((i) => i.kind === "proposal");
  assert.equal(cards.length, 4);
  const [milk, research, unwanted, cityHall] = cards.map((c) => c.id);
  const t1 = taskFromProposal(milk);
  assert.equal(t1.status, "inbox");
  assert.equal(t1.assigneeType, "human");
  assert.equal(t1.createdBy, "human");
  assert.match(t1.description ?? "", /受付のチャットから/);
  assert.equal(taskFromProposal(milk).id, t1.id, "押し直しても同じ");
  const t2 = taskFromProposal(research);
  assert.equal(t2.status, "todo");
  assert.equal(t2.assigneeType, "ai");
  assert.equal(t2.assigneeId, "claude-code:haruki");
  assert.equal(t2.dueDate, "2026-12-20");
  assert.match(t2.description ?? "", /^3社を比べる/);
  const t3 = taskFromProposal(cityHall);
  assert.equal(t3.status, "todo", "人間の分でも、日付があれば Todo");
  assert.equal(t3.scheduledDate, "2026-12-09");
  dismissProposal(unwanted);
  assert.throws(() => taskFromProposal(unwanted), /外した札/);
  assert.throws(() => dismissProposal(milk), /もうタスクにした/);
  const after = chatView().conversation!.items.filter((i) => i.kind === "proposal");
  assert.deepEqual(
    after.map((c) => [c.task?.seq ?? null, c.dismissed]),
    [
      [t1.seq, false],
      [t2.seq, false],
      [null, true],
      [t3.seq, false],
    ]
  );
  // 次の話しかけで、人間がどうしたかを受付に伝える。伝えたら、もう繰り返さない
  const s2 = script([reply([text("了解")]), reply([text("了解")])]);
  setChatModelForTest(s2.call);
  await turn("ありがとう");
  const head = (m: Record<string, unknown>) => ((m as { messages: { content: { text?: string }[] }[] }).messages.at(-1)!.content[0].text ?? "");
  const first = head(s2.sent[0]);
  assert.match(first, new RegExp(`札「牛乳を買う」は、人間が押してタスク #${t1.seq} になりました`));
  assert.match(first, new RegExp(`札「競合を調べる」は、人間が押してタスク #${t2.seq} になりました`));
  assert.match(first, /札「要らない札」は、人間が外しました/);
  await turn("もう一つ");
  assert.doesNotMatch(head(s2.sent[1]), /札「/);
});

test("人間の発言を1回押してタスクにする: 1行目は追加の欄と同じ記法(日時は Todo)。2行目からは説明。押し直しても同じ", async () => {
  reset();
  setChatModelForTest(script([reply([text("はい")])]).call);
  await turn("歯医者に電話 明日10:00\n保険証を持つ");
  await turn("牛乳");
  const humans = chatView().conversation!.items.filter((i) => i.kind === "human");
  const a = taskFromLine(humans[0].id);
  assert.equal(a.title, "歯医者に電話");
  assert.equal(a.status, "todo");
  assert.ok(a.scheduledDate, "明日の日付が付く");
  assert.match(a.description ?? "", /^保険証を持つ\n\n\(受付のチャットから\)$/);
  assert.equal(a.timeBlockStart?.slice(11, 16), "10:00");
  assert.equal(taskFromLine(humans[0].id).id, a.id);
  const b = taskFromLine(humans[1].id);
  assert.equal(b.status, "inbox");
  const refreshed = chatView().conversation!.items.filter((i) => i.kind === "human");
  assert.equal(refreshed[0].task?.seq, a.seq);
  // 受付の返事や道具の結果の行は、タスクにできない
  const aiRow = getDb().get<{ id: number }>(sql`SELECT id FROM chat_messages WHERE role = 'assistant' LIMIT 1`)!;
  assert.throws(() => taskFromLine(aiRow.id), /あなたの発言が見つかりません/);
});

test("一度に動く話しかけは1つ。書いている間は、途中の文を読める", async () => {
  reset();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  setChatModelForTest(async (_p, on) => {
    on.text("考え中の");
    await gate;
    return reply([text("考え中の返事")]);
  });
  const first = turn("1つ目");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(liveTurn()?.text, "考え中の");
  await assert.rejects(turn("2つ目"), ChatBusyError);
  release();
  await first;
  assert.equal(liveTurn(), null);
  const humans = chatView().conversation!.items.filter((i) => i.kind === "human");
  assert.deepEqual(
    humans.map((h) => (h.kind === "human" ? h.text : "")),
    ["1つ目"],
    "断った2つ目は残さない"
  );
});

test("月の上限に近い時は、話しかけを受けず、何も残さない", async () => {
  reset();
  setChatModelForTest(script([reply([text("x")])]).call);
  recordUsage({ at: new Date().toISOString(), conversationId: null, model: "x", tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, usd: 199 });
  await assert.rejects(turn("こんにちは"), (e: Error) => e instanceof ChatStoppedError && /上限/.test(e.message));
  assert.equal(openConversation(), null);
});

test("話の切り替え: 6時間あけたか、読む量が多くなりすぎたら、新しい話にする。空の話は使い回す", async () => {
  reset();
  setChatModelForTest(script([reply([text("はい")])]).call);
  const t0 = new Date("2026-12-06T00:00:00Z");
  const e1 = await turn("最初", t0);
  const conv1 = (e1[0] as Extract<ChatEvent, { type: "start" }>).conversationId;
  const later = new Date(t0.getTime() + (IDLE_HOURS * 3600 - 60) * 1000);
  assert.equal(conversationForTurn(later).id, conv1, "6時間より前は同じ話");
  const e2 = await turn("あとで", new Date(t0.getTime() + (IDLE_HOURS * 3600 + 60) * 1000));
  const start2 = e2[0] as Extract<ChatEvent, { type: "start" }>;
  assert.notEqual(start2.conversationId, conv1);
  assert.equal(start2.rolled, "idle");
  assert.ok(e2.some((e) => e.type === "notice" && /6時間/.test(e.text)));
  assert.equal(apiMessages(start2.conversationId).length, 2, "前の話は送らない");
  assert.equal(chatView().previous, null, "今の話がある間は、前の話を出さない");
  recordUsage({ at: new Date().toISOString(), conversationId: start2.conversationId, model: "claude-opus-5-5", tokens: { input: 10, output: 0, cacheRead: MAX_CONTEXT_TOKENS, cacheWrite: 0 }, usd: 0 });
  const e3 = await turn("長くなった", new Date(t0.getTime() + (IDLE_HOURS * 3600 + 120) * 1000));
  assert.equal((e3[0] as Extract<ChatEvent, { type: "start" }>).rolled, "long");
  // 「新しい話」を押した後、空の話は1つだけ
  closeConversation();
  assert.equal(openConversation(), null);
  const a = conversationForTurn();
  assert.equal(conversationForTurn().id, a.id);
  // 今の話が空の時は、前の話の終わりを出す
  const v = chatView();
  assert.equal(v.conversation, null);
  assert.ok(v.previous && v.previous.items.length > 0);
});

test("Claude が断った時: 断った事だけを受付の返事として残し、人間に案内を出す", async () => {
  reset();
  setChatModelForTest(script([reply([text("途中まで")], "refusal")]).call);
  const events = await turn("何か");
  assert.ok(events.some((e) => e.type === "notice" && /新しい話/.test(e.text)));
  const items = chatView().conversation!.items;
  assert.deepEqual(
    items.map((i) => ("text" in i ? i.text : "")),
    ["何か", "(この話には答えられませんでした)"]
  );
});

test("呼び出しが失敗した時: 人間の発言は残し、誤りを流す。次の発言は前の発言とまとめて送る", async () => {
  reset();
  const s = script([new Error("network down"), reply([text("今度は届きました")])]);
  setChatModelForTest(s.call);
  const events = await turn("1回目");
  assert.deepEqual(
    events.map((e) => e.type),
    ["start", "error"]
  );
  assert.equal(liveTurn(), null);
  await turn("2回目");
  const msgs = (s.sent[1] as { messages: { role: string; content: { text: string }[] }[] }).messages;
  assert.equal(msgs.length, 1, "続いた人間の発言は1つにまとめる");
  assert.deepEqual(
    msgs[0].content.filter((_, i) => i % 2 === 1).map((b) => b.text),
    ["1回目", "2回目"]
  );
});

test("出力の上限で切れた道具の呼び出しは動かさず、残さない", async () => {
  reset();
  setChatModelForTest(script([reply([text("札を"), use("t", "propose_task", { title: "途中", assignee: "human" })], "max_tokens")]).call);
  const events = await turn("何か");
  assert.ok(events.some((e) => e.type === "notice" && /切れました/.test(e.text)));
  assert.equal(getDb().get<{ n: number }>(sql`SELECT count(*) AS n FROM chat_proposals`)!.n, 0);
  assert.equal(getDb().get<{ n: number }>(sql`SELECT count(*) AS n FROM chat_messages WHERE role = 'assistant'`)!.n, 0);
});

test(`道具の呼び出しは1回の話しかけで${MAX_CALLS}回まで。止めた後も、話の形は崩れない`, async () => {
  reset();
  let n = 0;
  setChatModelForTest(async () => reply([use(`s${n++}`, "search_tasks", { query: "x" })], "tool_use"));
  const events = await turn("ずっと探して");
  assert.equal(n, MAX_CALLS);
  assert.ok(events.some((e) => e.type === "notice" && /止めました/.test(e.text)));
  const conv = openConversation()!;
  const msgs = apiMessages(conv.id);
  assert.equal(msgs.at(-1)!.role, "user", "最後は道具の結果(呼び出しに結果の無い形を残さない)");
});

test("代わりのモデルへ移った返事: 最後の印より前の、考えた跡と道具の呼び出しは送り返さない。印と文は残す", () => {
  const fb = { type: "fallback", from: { model: "claude-opus-5-5" }, to: { model: "claude-opus-5" } };
  const c = [thinking, text("前半"), use("u0", "search_tasks", {}), fb, thinking, text("後半"), use("u1", "search_tasks", {})];
  assert.deepEqual(echoable(c), [text("前半"), fb, thinking, text("後半"), use("u1", "search_tasks", {})]);
  assert.deepEqual(echoable([thinking, text("a")]), [thinking, text("a")], "印が無ければそのまま");
});

test("タスクを探す・読む: 番号・題名・状態・担当・日付を1行で返す。読むだけで書き換えない", () => {
  reset();
  const t = createTask({ title: "受付テストの企画書", status: "todo", scheduledDate: "2026-12-09", description: "企画書を書く" }, "human");
  const closed = createTask({ title: "受付テストの済んだ物", status: "done" }, "human");
  addComment(t.id, "表紙は青にする", "human");
  const ctx = { conversationId: 0, messageId: 0, now: new Date() };
  const found = runChatTool("search_tasks", { query: "受付テスト" }, ctx);
  assert.equal(found.isError, false);
  assert.match(found.content, new RegExp(`#${t.seq} 受付テストの企画書 / \\[Todo\\] / 担当: 人間 / 予定日 2026-12-09`));
  assert.doesNotMatch(found.content, /済んだ物/, "既定は終わっていない物だけ");
  assert.match(runChatTool("search_tasks", { query: "受付テスト", scope: "done" }, ctx).content, new RegExp(`^#${closed.seq} 受付テストの済んだ物 / \\[Done\\]`));
  assert.match(runChatTool("search_tasks", { query: "受付テスト", scope: "all" }, ctx).content, /企画書[\s\S]*済んだ物|済んだ物[\s\S]*企画書/);
  assert.match(runChatTool("search_tasks", { date: "2026-12-09" }, ctx).content, /受付テストの企画書/);
  const one = runChatTool("get_task", { seq: t.seq }, ctx);
  assert.match(one.content, /説明:\n企画書を書く/);
  assert.match(one.content, /新しいコメント\(新しい順\):\n- \d{4}-\d{2}-\d{2}\(.\) \d{2}:\d{2} 人間: 表紙は青にする/);
  assert.match(runChatTool("get_task", { seq: 999999 }, ctx).content, /見つかりませんでした/);
  assert.equal(runChatTool("get_task", { seq: "x" }, ctx).isError, true);
  assert.equal(runChatTool("delete_task", {}, ctx).isError, true, "無い道具は断る");
  assert.equal(getTask(t.id)!.title, t.title);
});

test("断られた訳: ワークスペースを選ばずに作った鍵は、作り直しを案内する(12/6 の本番で起きた)。ほかの 400 は開発AI へ", () => {
  // SDK が API の返事から作るのと同じ形で作る
  const bad = (message: string) =>
    Anthropic.APIError.generate(400, { type: "error", error: { type: "invalid_request_error", message } }, undefined, new Headers());
  const org =
    "This API key is not scoped to a workspace, so this request must include the anthropic-workspace-id header with the ID of the workspace to use. Add the header, or use an API key that is scoped to a workspace.";
  assert.equal(friendlyError(bad(org)), WORKSPACE_KEY_HELP);
  assert.match(WORKSPACE_KEY_HELP, /Workspace/);
  assert.match(friendlyError(bad("Your credit balance is too low to access the Anthropic API.")), /クレジットが足りません/);
  assert.match(friendlyError(bad("messages.0: something else")), /開発AI に伝えて/);
  assert.match(friendlyError(new Error("x")), /受け取れませんでした/);
});

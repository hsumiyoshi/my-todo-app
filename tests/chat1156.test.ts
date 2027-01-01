/**
 * 受付のチャット(#1156)。人間は「AI の画面でチャット形式でぼんぼんタスクを切りたい」と書き、
 * 相手は受付1人・Claude API の Opus・月200ドルまで、と決めた(質問560・561)。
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
import { addComment, createTask, getTask, updateTask } from "../lib/tasks";
import { addDayNote } from "../lib/days";
import { receive } from "../lib/lifelog/store";
import { saveWeeklySettings } from "../lib/lifelog/week";
import { setKakeiFetch } from "../lib/lifeplan/kakei";
import { resetTradeCache, setTradeFetch } from "../lib/trade/client";
import { closeIdle, markProcessed, receiveSegments } from "../lib/voice/store";
import { costOf, monthSpend, priceOf, recordUsage, TURN_RESERVE_USD } from "../lib/chat/cost";
import { chatApiKey, chatKeyInfo, checkChatKey, clearChatKey, scrubChatSecrets, setChatKey } from "../lib/chat/settings";
import {
  apiMessages,
  applyChange,
  chatView,
  closeConversation,
  conversationForTurn,
  dismissProposal,
  IDLE_HOURS,
  MAX_CONTEXT_TOKENS,
  openConversation,
  taskFromLine,
  taskFromProposal,
  type ChatItem as ChatItemT,
} from "../lib/chat/store";
import { CHAT_TOOLS, runChatTool } from "../lib/chat/tools";
import { CHAT_SYSTEM } from "../lib/chat/prompt";
import Anthropic from "@anthropic-ai/sdk";
import {
  ChatBusyError,
  ChatStoppedError,
  CHAT_MODEL,
  echoable,
  friendlyError,
  WORKSPACE_KEY_HELP,
  liveTurn,
  MAX_CALLS,
  nowLabel,
  PROMPT_HASH,
  runChatTurn,
  setChatModelForTest,
  type ChatEvent,
  type ModelCall,
  type ModelReply,
} from "../lib/chat/turn";

const USAGE = { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0 };
const reply = (content: unknown[], stop: string = "end_turn"): ModelReply => ({ content, stop_reason: stop, model: "claude-opus-5-6", usage: USAGE });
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

test("費用: 秘書のモデルは 入力4・出力20・読む0.2・書く5 ドル/100万。日付の付いた名前も同じ料金。知らないモデルは高い方で数える", () => {
  assert.deepEqual(priceOf(CHAT_MODEL), { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 }, "料金の表に、今のモデルが入っている(無いと2割5分高く数える)");
  assert.equal(priceOf(`${CHAT_MODEL}-20270101`).input, 4);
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
    "claude-opus-5-6",
    "claude-opus-5"
  );
  assert.equal(c.usd, 9, "秘書のモデルの 4ドル + Opus 5 の 5ドル");
  assert.equal(c.tokens.input, 2_000_000);
});

test("月の合計: 今月の分だけ数える。上限から1回分の見込みを引いた所で止める", () => {
  reset();
  const now = new Date(2026, 11, 15, 12);
  recordUsage({ at: new Date(2026, 10, 30, 23).toISOString(), conversationId: null, model: "claude-opus-5-6", tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, usd: 150 });
  recordUsage({ at: new Date(2026, 11, 1, 0, 1).toISOString(), conversationId: null, model: "claude-opus-5-6", tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, usd: 10 });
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
  assert.equal(p.model, "claude-opus-5-6");
  assert.equal(p.fallbacks, "default");
  assert.deepEqual(p.betas, ["server-side-fallback-2026-07-01", "thinking-binding-controls-2026-08-01"]);
  assert.deepEqual(p.thinking, { type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } });
  assert.deepEqual(p.output_config, { effort: "medium" });
  assert.deepEqual(p.cache_control, { type: "ephemeral" });
  assert.equal(p.system[0].text, CHAT_SYSTEM);
  assert.deepEqual(p.system[0].cache_control, { type: "ephemeral" });
  assert.equal("tool_choice" in p, false, "このモデルは道具の強制を断る(auto のまま)");
  assert.deepEqual(
    p.tools.map((t) => t.name),
    [
      "get_day",
      "get_kakei",
      "get_lifelog",
      "get_mind",
      "get_skill",
      "get_task",
      "get_trade",
      "get_voice",
      "propose_change",
      "propose_estimates",
      "propose_judgment",
      "propose_note",
      "propose_order",
      "propose_route",
      "propose_skill",
      "propose_status",
      "propose_task",
      "search_tasks",
      "search_voice",
    ],
    "名前の順(毎回同じ並び。#1336 で秘書長の道具を3つ、#1348 で振り分けと順番の札を2つ、#1531 で現況の札を足した)"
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
  assert.equal(monthSpend(now).calls, 1);
});

test("決まり文に、持ち主の名前と、名前の入った AI のセッション名を入れない(API へ送るため)", () => {
  assert.ok(!/haruki|ハルキ/i.test(CHAT_SYSTEM));
  assert.ok(!/haruki|ハルキ/i.test(JSON.stringify(CHAT_TOOLS)));
});

test("#1163 strict の道具は API の上限に収まる(超えると、話しかけのたびに 400 で断られる)", () => {
  type Schema = { type?: unknown; anyOf?: unknown[]; properties?: Record<string, Schema>; required?: string[]; items?: Schema };
  // 省ける欄(required に無い欄)と、型を2つ以上持つ欄を、入れ子の中まで数える
  const count = (s: Schema): { optional: number; unions: number } => {
    let optional = 0;
    let unions = 0;
    for (const [name, p] of Object.entries(s.properties ?? {})) {
      if (!(s.required ?? []).includes(name)) optional++;
      if (Array.isArray(p.type) || p.anyOf) unions++;
      const inner = count(p);
      optional += inner.optional;
      unions += inner.unions;
    }
    if (s.items) {
      const inner = count(s.items);
      optional += inner.optional;
      unions += inner.unions;
    }
    return { optional, unions };
  };
  const strict = CHAT_TOOLS.filter((t) => (t as { strict?: boolean }).strict === true);
  const total = strict.map((t) => count(t.input_schema as unknown as Schema)).reduce((a, b) => ({ optional: a.optional + b.optional, unions: a.unions + b.unions }), { optional: 0, unions: 0 });
  assert.ok(strict.length <= 20, `strict の道具は20まで(今 ${strict.length})`);
  assert.ok(total.optional <= 24, `strict の道具の省ける欄は、合わせて24まで(今 ${total.optional})`);
  // 今は23(#1245 で propose_task と propose_change に estimate_min を1つずつ、#1510 で time を1つずつ足した)。増やす時は、ここと docs/DESIGN.md を直す
  assert.equal(total.optional, 23);
  assert.ok(total.unions <= 16, `strict の道具の、型を2つ持つ欄は16まで(今 ${total.unions})`);
  // 欄の多い get_kakei は strict にせず、入力はアプリで確かめる(誤った形は家計アプリへ送らない。#1162 の試しで確かめる)
  const kakei = CHAT_TOOLS.find((t) => t.name === "get_kakei") as { strict?: boolean } | undefined;
  assert.ok(kakei && kakei.strict !== true);
});

test("今の日時は日本時間で書く(サーバーの時刻帯によらない)", () => {
  assert.equal(nowLabel(new Date("2026-12-06T15:05:00Z")), "2026-12-07(月) 00:05");
});

test("道具: 札を出す → 道具の結果を返す → 続きの返事。札は返事の後に並び、発言は足すだけ", async () => {
  reset();
  const s = script([
    reply([thinking, text("札を出します。"), use("tu_1", "propose_task", { title: "歯医者を予約する", description: "定期の検診。午前に行ける日", assignee: "human", scheduled_date: "2026-12-08" })], "tool_use"),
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

test("札をタスクにする: 人間の分も Todo(#1484。前は日付が無ければ Inbox)、AI の分はその AI への Todo。押し直しても同じタスク", async () => {
  reset();
  const s = script([
    reply(
      [
        use("a", "propose_task", { title: "牛乳を買う", description: "帰りにスーパーで1本", assignee: "human" }),
        use("b", "propose_task", { title: "競合を調べる", description: "3社を比べる", assignee: "business", due_date: "2026-12-20" }),
        use("c", "propose_task", { title: "要らない札", description: "人間が外す札", assignee: "dev" }),
        use("d", "propose_task", { title: "役所に行く", description: "住民票を1通取る", assignee: "human", scheduled_date: "2026-12-09" }),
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
  // 人間が押して作る物は、日付が無くても Todo から始める(#1484)
  assert.equal(t1.status, "todo");
  assert.equal(t1.assigneeType, "human");
  assert.equal(t1.createdBy, "human");
  assert.match(t1.description ?? "", /秘書との話から/);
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

test("#1165 札の説明は必ず書く。題名の繰り返しも断る", async () => {
  reset();
  const no = await runChatTool("propose_task", { title: "R1165 説明なし", assignee: "dev" });
  assert.equal(no.isError, true);
  assert.match(no.content, /description/);
  assert.equal((await runChatTool("propose_task", { title: "R1165 空白だけ", description: "   ", assignee: "dev" })).isError, true);
  const echo = await runChatTool("propose_task", { title: "R1165 題名と同じ", description: " R1165 題名と同じ。", assignee: "dev" });
  assert.equal(echo.isError, true);
  assert.match(echo.content, /説明が題名と同じ/);
  const ok = await runChatTool("propose_task", { title: "R1165 説明あり", description: "何をどこまで", assignee: "dev" });
  assert.equal(ok.isError, false);
  assert.ok((CHAT_TOOLS.find((t) => t.name === "propose_task")!.input_schema.required as string[]).includes("description"), "API にも、説明は必ずと伝える");
});

test("#1165 同じ題名の札を重ねて出さない: 同じ返事の中・この話のまだ押されていない札・終わっていないタスク", async () => {
  reset();
  const s = script([
    reply(
      [
        use("a", "propose_task", { title: "R1165 薬局に行く", description: "処方箋を出す", assignee: "human" }),
        use("b", "propose_task", { title: "R1165　薬局に 行く。", description: "同じ用事の2枚目", assignee: "human" }),
      ],
      "tool_use"
    ),
    reply([text("札を出しました")]),
    reply([use("c", "propose_task", { title: "ｒ1165 薬局に行く", description: "次の話しかけで、もう1枚", assignee: "human" })], "tool_use"),
    reply([text("もう出しています")]),
  ]);
  setChatModelForTest(s.call);
  await turn("薬局に行かないと");
  const first = (s.sent[1] as { messages: { content: Record<string, unknown>[] }[] }).messages.at(-1)!.content;
  assert.deepEqual(
    first.map((r) => [r.tool_use_id, r.is_error ?? false]),
    [
      ["a", false],
      ["b", true],
    ],
    "同じ返事の2枚目は断る(全角・空白・句点の違いは見ない)"
  );
  assert.match(String(first[1].content), /この返事でもう出しています/);
  await turn("やっぱり薬局");
  const second = (s.sent[3] as { messages: { content: Record<string, unknown>[] }[] }).messages.at(-1)!.content;
  assert.equal(second[0].is_error, true);
  assert.match(String(second[0].content), /この話でもう出しています/);
  const cards = chatView().conversation!.items.filter((i) => i.kind === "proposal");
  assert.equal(cards.length, 1, "残る札は1枚だけ");

  // 押してタスクにした後は、終わっていないタスクとして断る。タスクが終われば、また出せる
  const t = taskFromProposal(cards[0].id);
  const ctx = { conversationId: chatView().conversation!.id };
  const again = await runChatTool("propose_task", { title: "R1165 薬局に行く", description: "3枚目", assignee: "human" }, ctx);
  assert.equal(again.isError, true);
  assert.match(again.content, new RegExp(`#${t.seq}「R1165 薬局に行く」が、終わっていないタスクにあります`));
  updateTask(t.id, { status: "done" }, "human");
  assert.equal((await runChatTool("propose_task", { title: "R1165 薬局に行く", description: "次の分", assignee: "human" }, ctx)).isError, false);

  // 外した札は、比べない(人間が頼めば出し直せる)
  const s2 = script([reply([use("d", "propose_task", { title: "R1165 外す札", description: "外される", assignee: "human" })], "tool_use"), reply([text("出しました")])]);
  setChatModelForTest(s2.call);
  await turn("外す札を出して");
  const dropped = chatView().conversation!.items.filter((i) => i.kind === "proposal").at(-1)!;
  dismissProposal(dropped.id);
  assert.equal((await runChatTool("propose_task", { title: "R1165 外す札", description: "頼まれて出し直す", assignee: "human" }, ctx)).isError, false);

  // ほかの話の札とは比べない(タスクになっていなければ)
  assert.equal((await runChatTool("propose_task", { title: "R1165 外す札", description: "別の話", assignee: "human" }, { conversationId: -1 })).isError, false);
});

test("#1165 同じ中身の直す札を重ねて出さない。中身が違えば出せる", async () => {
  reset();
  const t = createTask({ title: "R1165 直す先", status: "todo" }, "human");
  const s = script([
    reply(
      [
        use("c1", "propose_change", { seq: t.seq, due_date: "2031-08-01" }),
        use("c2", "propose_change", { seq: t.seq, due_date: "2031-08-01" }),
        use("c3", "propose_change", { seq: t.seq, due_date: "2031-08-02" }),
      ],
      "tool_use"
    ),
    reply([text("出しました")]),
    reply([use("c4", "propose_change", { seq: t.seq, due_date: "2031-08-01" })], "tool_use"),
    reply([text("もう出しています")]),
  ]);
  setChatModelForTest(s.call);
  await turn("期限を8/1に");
  const rs = (s.sent[1] as { messages: { content: Record<string, unknown>[] }[] }).messages.at(-1)!.content;
  assert.deepEqual(
    rs.map((r) => [r.tool_use_id, r.is_error ?? false]),
    [
      ["c1", false],
      ["c2", true],
      ["c3", false],
    ]
  );
  await turn("もう一度");
  const again = (s.sent[3] as { messages: { content: Record<string, unknown>[] }[] }).messages.at(-1)!.content;
  assert.equal(again[0].is_error, true, "まだ押されていない同じ直す札があれば断る");
  const ctx = { conversationId: chatView().conversation!.id };
  assert.equal((await runChatTool("propose_change", { seq: t.seq, due_date: "2031-08-01", comment: "R1165 一言を足す" }, ctx)).isError, false, "一言が違えば、別の中身");
  // 外した直す札とは比べない(人間が頼めば出し直せる)
  const changes = chatView().conversation!.items.filter((i) => i.kind === "change");
  assert.equal(changes.length, 2);
  dismissProposal(changes[1].id);
  assert.equal((await runChatTool("propose_change", { seq: t.seq, due_date: "2031-08-02" }, { conversationId: chatView().conversation!.id })).isError, false);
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
  assert.match(a.description ?? "", /^保険証を持つ\n\n\(秘書との話から\)$/);
  assert.equal(a.timeBlockStart?.slice(11, 16), "10:00");
  assert.equal(taskFromLine(humans[0].id).id, a.id);
  const b = taskFromLine(humans[1].id);
  // 日時の無い発言も Todo(#1484)
  assert.equal(b.status, "todo");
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
  recordUsage({ at: new Date().toISOString(), conversationId: start2.conversationId, model: "claude-opus-5-6", tokens: { input: 10, output: 0, cacheRead: MAX_CONTEXT_TOKENS, cacheWrite: 0 }, usd: 0 });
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

test("返事の形が崩れた時(#1628): 崩れた返事は残さず、道具も動かさない。1回だけ送り直し、また崩れたら案内を出す", async () => {
  reset();
  const broken = reply([text("途中"), { type: "tool_use", id: "x1", name: "propose_task", input: { title: "崩れた札" } }], "schema_enforcement_failed");
  let s = script([broken, reply([text("こちらが返事です")])]);
  setChatModelForTest(s.call);
  let events = await turn("何か");
  assert.equal(s.sent.length, 2);
  assert.deepEqual(s.sent[1].messages, s.sent[0].messages, "崩れた返事を、次に送らない");
  assert.ok(!events.some((e) => e.type === "proposal" || e.type === "notice"));
  assert.deepEqual(
    chatView().conversation!.items.map((i) => ("text" in i ? i.text : "")),
    ["何か", "こちらが返事です"]
  );
  reset();
  s = script([broken, broken]);
  setChatModelForTest(s.call);
  events = await turn("何か");
  assert.equal(s.sent.length, 2, "送り直しは1回だけ");
  assert.ok(events.some((e) => e.type === "notice" && /返事の形が崩れた/.test(e.text)));
  assert.equal(events.at(-1)?.type, "done");
  assert.deepEqual(
    chatView().conversation!.items.map((i) => ("text" in i ? i.text : "")),
    ["何か"]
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
  const fb = { type: "fallback", from: { model: "claude-opus-5-6" }, to: { model: "claude-opus-5" } };
  const c = [thinking, text("前半"), use("u0", "search_tasks", {}), fb, thinking, text("後半"), use("u1", "search_tasks", {})];
  assert.deepEqual(echoable(c), [text("前半"), fb, thinking, text("後半"), use("u1", "search_tasks", {})]);
  assert.deepEqual(echoable([thinking, text("a")]), [thinking, text("a")], "印が無ければそのまま");
});

test("タスクを探す・読む: 番号・題名・状態・担当・日付を1行で返す。読むだけで書き換えない", async () => {
  reset();
  const t = createTask({ title: "受付テストの企画書", status: "todo", scheduledDate: "2026-12-09", description: "企画書を書く" }, "human");
  const closed = createTask({ title: "受付テストの済んだ物", status: "done" }, "human");
  addComment(t.id, "表紙は青にする", "human");
  const found = (await runChatTool("search_tasks", { query: "受付テスト" }));
  assert.equal(found.isError, false);
  assert.match(found.content, new RegExp(`#${t.seq} 受付テストの企画書 / \\[Todo\\] / 担当: 人間 / 予定日 2026-12-09`));
  assert.doesNotMatch(found.content, /済んだ物/, "既定は終わっていない物だけ");
  assert.match((await runChatTool("search_tasks", { query: "受付テスト", scope: "done" })).content, new RegExp(`^#${closed.seq} 受付テストの済んだ物 / \\[Done\\]`));
  assert.match((await runChatTool("search_tasks", { query: "受付テスト", scope: "all" })).content, /企画書[\s\S]*済んだ物|済んだ物[\s\S]*企画書/);
  assert.match((await runChatTool("search_tasks", { date: "2026-12-09" })).content, /受付テストの企画書/);
  const one = (await runChatTool("get_task", { seq: t.seq }));
  assert.match(one.content, /説明:\n企画書を書く/);
  assert.match(one.content, /新しいコメント\(新しい順\):\n- \d{4}-\d{2}-\d{2}\(.\) \d{2}:\d{2} 人間: 表紙は青にする/);
  assert.match((await runChatTool("get_task", { seq: 999999 })).content, /見つかりませんでした/);
  assert.equal((await runChatTool("get_task", { seq: "x" })).isError, true);
  assert.equal((await runChatTool("delete_task", {})).isError, true, "無い道具は断る");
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

// ---- #1160: タスクの外の物を読む(人間は「全文・明細まで」と「カレンダーは my-todo の予定」を選んだ。質問567・568) ----

test("#1160 その日の予定: 時間枠のある物は時刻順、祝日と日の注記、期限・予定日の印を返す", async () => {
  reset();
  const day = "2031-05-12";
  createTask({ title: "R1160 午後の打ち合わせ", status: "todo", timeBlockStart: `${day}T14:00:00`, timeBlockEnd: `${day}T15:00:00` }, "human");
  createTask({ title: "R1160 朝の電話", status: "todo", timeBlockStart: `${day}T09:00:00` }, "human");
  createTask({ title: "R1160 書類の期限", status: "todo", dueDate: day }, "human");
  addDayNote(day, "R1160 出張", "human");
  const r = await runChatTool("get_day", { date: day });
  assert.equal(r.isError, false);
  const lines = r.content.split("\n");
  assert.equal(lines[0], `${day} の予定`);
  assert.ok(lines.includes("注記: R1160 出張"));
  const order = lines.filter((l) => l.includes("R1160") && !l.startsWith("注記"));
  assert.match(order[0], /^09:00 #\d+ R1160 朝の電話 \[todo\] 担当: 人間 \(予定日\)$/);
  assert.match(order[1], /^14:00〜15:00 #\d+ R1160 午後の打ち合わせ/);
  assert.match(order[2], /^終日 #\d+ R1160 書類の期限 .*\(期限\)$/);
  assert.equal((await runChatTool("get_day", { date: "2031-05-13" })).content, "2031-05-13 の予定はありません。");
  assert.equal((await runChatTool("get_day", { date: "5/12" })).isError, true);
});

test("#1160 聞き取り: 言葉で探すと id・日時・題名・要約を返す。1件の全文は話し手つきで、長い物は続きを from_char で読む", async () => {
  const at = (s: number) => new Date(Date.parse("2031-04-01T01:00:00Z") + s * 1000);
  let id: number | null = null;
  for (let i = 0; i < 3; i++)
    id = receiveSegments({ segments: [{ id: `r1160-${i}`, text: i === 1 ? "R1160 見積もりの話です" : `R1160 あいさつ${i}`, is_user: i !== 1, speaker: i === 1 ? "SPEAKER_01" : "SPEAKER_00" }] }, at(i)).conversationId;
  assert.ok(id);
  closeIdle(at(3600));
  markProcessed(id!, { title: "R1160 見積もりの相談", summary: "R1160 来週までに見積もりを出す", task_ids: [], note_ids: [] }, "ai:claude-code:voice");
  const found = await runChatTool("search_voice", { query: "R1160 見積もり" });
  assert.match(found.content, new RegExp(`^\\[id ${id}\\] 2031-04-01\\(火\\) 10:00 R1160 見積もりの相談\\n  要約: R1160 来週までに見積もりを出す`));
  assert.equal((await runChatTool("search_voice", { query: "R1160 無い言葉" })).content, "見つかりませんでした。");
  const full = await runChatTool("get_voice", { id });
  assert.match(full.content, /聞き取りAIの要約: R1160 来週までに見積もりを出す/);
  assert.match(full.content, /自分: R1160 あいさつ0\n相手\(1\): R1160 見積もりの話です\n自分: R1160 あいさつ2/);
  assert.doesNotMatch(full.content, /続きは/);
  const tail = await runChatTool("get_voice", { id, from_char: 10 });
  assert.match(tail.content, /全文\(\d+字のうち 10〜\d+字\):\nあいさつ0\n相手\(1\): R1160 見積もりの話です/, "10字目から返す");
  assert.doesNotMatch(tail.content, /自分: R1160 あいさつ0/, "頭からは返さない");
  assert.match((await runChatTool("get_voice", { id: 999999 })).content, /見つかりませんでした/);
});

test("#1160 ライフログ: 1日の記録(気分・健康も)と週の集計を読む。記録庫の画面で AI の読む口を止めていれば読まない", async () => {
  const day = "2031-06-02";
  receive({ type: "location", at: `${day}T09:00:00+09:00`, lat: 35.6812, lon: 139.7671, place: "R1160 東京駅", event: "arrive" }, new Date("2031-06-02T12:00:00Z"));
  receive({ type: "payment", at: `${day}T09:10:00+09:00`, merchant: "R1160 カフェ", amount: 480, card: "カード" }, new Date("2031-06-02T12:00:00Z"));
  receive({ type: "mood", at: `${day}T21:00:00+09:00`, score: 4 }, new Date("2031-06-02T13:00:00Z"));
  const d = await runChatTool("get_lifelog", { day });
  assert.match(d.content, new RegExp(`^${day} の記録 2件\n気分: 4`), "気分も渡す(全文・明細までと決めた)");
  assert.match(d.content, /09:00 location .*R1160 東京駅/);
  assert.match(d.content, /09:10 payment .*R1160 カフェ.*480/);
  const w = await runChatTool("get_lifelog", { week: day });
  assert.equal(w.isError, false);
  assert.doesNotThrow(() => JSON.parse(w.content), "週の集計は JSON で返す");
  assert.equal((await runChatTool("get_lifelog", {})).isError, true, "day か week のどちらか1つ");
  assert.equal((await runChatTool("get_lifelog", { day, week: day })).isError, true);
  saveWeeklySettings({ aiRead: false });
  try {
    assert.match((await runChatTool("get_lifelog", { day })).content, /止めています/);
    assert.match((await runChatTool("get_lifelog", { week: day })).content, /止めています/);
  } finally {
    saveWeeklySettings({ aiRead: true });
  }
});

test("#1160 家計とトレード: つなぎ先が無い時はそう答える。トレードは画面と同じ道(上限つき)で読み、要る物だけ返す", async () => {
  const prev = { url: process.env.KAKEI_URL, tok: process.env.KAKEI_LIFEPLAN_TOKEN, duo: process.env.DUO_VIEW_KEY };
  delete process.env.KAKEI_URL;
  delete process.env.KAKEI_LIFEPLAN_TOKEN;
  delete process.env.DUO_VIEW_KEY;
  try {
    assert.match((await runChatTool("get_kakei", { part: "summary" })).content, /家計アプリを読めませんでした: .*設定されていません/);
    assert.match((await runChatTool("get_kakei", { part: "transactions" })).content, /家計アプリを読めませんでした: .*設定されていません/);
    assert.match((await runChatTool("get_trade", { part: "summary" })).content, /トレードのつなぎ先が、まだ設定されていません/);
    process.env.DUO_VIEW_KEY = "k";
    resetTradeCache();
    const urls: string[] = [];
    setTradeFetch(async (url) => {
      urls.push(String(url));
      return Response.json({ received: true, age_sec: 5, account: { balance: "10000.00", equity: "10010.00", currency: "USD" }, positions: [], orders: [] });
    });
    const r = await runChatTool("get_trade", { part: "summary" });
    assert.equal(r.isError, false);
    assert.match(r.content, /10000|10010/);
    assert.deepEqual(urls.map((u) => new URL(u).pathname), ["/v/state"], "要る物だけ読む");
    assert.equal((await runChatTool("get_trade", { part: "all" })).isError, true);
  } finally {
    setTradeFetch(null);
    resetTradeCache();
    for (const [k, v] of [["KAKEI_URL", prev.url], ["KAKEI_LIFEPLAN_TOKEN", prev.tok], ["DUO_VIEW_KEY", prev.duo]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("#1162 家計の明細: 家計アプリの明細の口を、ライフプランの鍵で、頼まれた種類と絞り方だけで読む", async () => {
  const prev = { url: process.env.KAKEI_URL, tok: process.env.KAKEI_LIFEPLAN_TOKEN };
  process.env.KAKEI_URL = "https://kakei.example/";
  process.env.KAKEI_LIFEPLAN_TOKEN = "lp-key";
  const seen: { url: string; auth: string | null; redirect: RequestRedirect | undefined }[] = [];
  let answer: () => Response = () => Response.json({ kind: "card_lines", lines: [{ merchant: "作り物の店", payAmount: 1234 }] });
  setKakeiFetch(async (url, init) => {
    seen.push({ url: String(url), auth: new Headers(init?.headers).get("authorization"), redirect: init?.redirect });
    return answer();
  });
  try {
    const r = await runChatTool("get_kakei", { part: "card_lines", card: "VISA", pay_month: "2026-11" });
    assert.equal(r.isError, false);
    assert.match(r.content, /作り物の店/);
    const u = new URL(seen[0].url);
    assert.equal(u.origin + u.pathname, "https://kakei.example/api/chat-read");
    assert.deepEqual(Object.fromEntries(u.searchParams), { kind: "card_lines", card: "VISA", pay_month: "2026-11" }, "頼まれた種類と絞り方だけを送る");
    assert.equal(seen[0].auth, "Bearer lp-key");
    assert.equal(seen[0].redirect, "manual", "ログインの画面へ送られても追わない");
    // 家計アプリを出し直す前(口が無く、ログインの画面へ送る)
    answer = () => new Response(null, { status: 307, headers: { location: "/login" } });
    assert.match((await runChatTool("get_kakei", { part: "transactions" })).content, /明細を読む口がまだありません/);
    answer = () => new Response("not found", { status: 404 });
    assert.match((await runChatTool("get_kakei", { part: "transactions" })).content, /明細を読む口がまだありません/);
    // 鍵を断られた・誤った問い・壊れた返事
    answer = () => Response.json({ error: "unauthorized" }, { status: 401 });
    assert.match((await runChatTool("get_kakei", { part: "month" })).content, /鍵を断りました/);
    answer = () => Response.json({ error: "from は to より前の月にしてください" }, { status: 400 });
    assert.match((await runChatTool("get_kakei", { part: "categories", from: "2026-11", to: "2026-10" })).content, /家計アプリを読めませんでした: from は to より前の月にしてください/);
    answer = () => new Response("<html>", { status: 200 });
    assert.match((await runChatTool("get_kakei", { part: "daily" })).content, /返事の形が読めません/);
    // 形の違う入力は、家計アプリに送らずに断る
    const before = seen.length;
    for (const bad of [{}, { part: "all" }, { part: "month", month: "2026-13" }, { part: "daily", day: "2026-11" }, { part: "transactions", from: "11月" }, { part: "transactions", q: "あ".repeat(61) }]) assert.equal((await runChatTool("get_kakei", bad)).isError, true, JSON.stringify(bad));
    assert.equal(seen.length, before);
  } finally {
    setKakeiFetch(null);
    for (const [k, v] of [["KAKEI_URL", prev.url], ["KAKEI_LIFEPLAN_TOKEN", prev.tok]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("#1160 決まり文か道具の一覧が変わったら、次の話しかけで新しい話にする(前の考えた跡とキャッシュが使えないため)", async () => {
  reset();
  setChatModelForTest(script([reply([text("はい")])]).call);
  const e1 = await turn("最初");
  const first = (e1[0] as Extract<ChatEvent, { type: "start" }>).conversationId;
  assert.equal(conversationForTurn(new Date(), PROMPT_HASH).id, first, "同じ印なら同じ話");
  const r = conversationForTurn(new Date(), "old-hash-0000000");
  assert.equal(r.rolled, "rules");
  assert.notEqual(r.id, first);
  // 前の版の話(印が無い)も、新しい印の話しかけで新しい話になる
  getDb().run(sql`UPDATE chat_conversations SET prompt_hash = NULL WHERE id = ${r.id}`);
  getDb().run(sql`INSERT INTO chat_messages (conversation_id, role, content, text, created_at) VALUES (${r.id}, 'user', '[]', 'x', ${new Date().toISOString()})`);
  const e2 = await turn("次");
  assert.equal((e2[0] as Extract<ChatEvent, { type: "start" }>).rolled, "rules");
  assert.ok(e2.some((e) => e.type === "notice" && /決まりと道具が変わった/.test(e.text)));
});

// ---- #1161: 受付から既にあるタスクを直す(直す札。押すと人間の操作として直る) ----

test("#1161 直す札: 変わる所を「前 → 後」で出し、押すと人間の操作として直る。押し直しても二度は直さない", async () => {
  reset();
  const t = createTask({ title: "R1161 見積もりを出す", status: "todo", scheduledDate: "2031-07-01" }, "human");
  const s = script([
    reply(
      [
        use("c1", "propose_change", { seq: t.seq, scheduled_date: "2031-07-03", assignee: "business", comment: "R1161 金額は先方に確かめる" }),
        use("c2", "propose_change", { seq: t.seq, status: "done" }),
      ],
      "tool_use"
    ),
    reply([text("札を2枚出しました")]),
  ]);
  setChatModelForTest(s.call);
  await turn("見積もりは3日にずらして、事業AIに頼んで");
  const tr = (s.sent[1] as { messages: { content: Record<string, unknown>[] }[] }).messages[2].content;
  assert.match(String(tr[0].content), new RegExp(`^#${t.seq} を直す札を出しました\\(予定日: 7/1 → 7/3、担当: あなた → 事業AI、コメントを足す\\)。人間が押すと直ります。まだ直していません。$`));
  assert.equal(getTask(t.id)!.scheduledDate, "2031-07-01", "札を出しただけでは直らない");
  const cards = chatView().conversation!.items.filter((i) => i.kind === "change");
  assert.equal(cards.length, 2);
  const [move, finish] = cards as Extract<(typeof cards)[number], { kind: "change" }>[];
  assert.deepEqual(
    move.lines.map((l) => [l.label, l.fromText, l.toText]),
    [
      ["予定日", "7/1", "7/3"],
      ["担当", "あなた", "事業AI"],
    ]
  );
  assert.equal(move.comment, "R1161 金額は先方に確かめる");
  const after = applyChange(move.id);
  assert.equal(after.scheduledDate, "2031-07-03");
  assert.equal(after.assigneeType, "ai");
  assert.equal(after.assigneeId, "claude-code:haruki");
  assert.equal(after.updatedBy, "human", "人間の操作として直す");
  const comments = getDb().all<{ actor: string; detail: string }>(sql`SELECT actor, detail FROM activity_log WHERE task_id = ${t.id} AND action = 'comment'`);
  assert.equal(comments.length, 1);
  assert.equal(comments[0].actor, "human");
  assert.match(comments[0].detail, /R1161 金額は先方に確かめる/);
  applyChange(move.id);
  assert.equal(getDb().all(sql`SELECT 1 FROM activity_log WHERE task_id = ${t.id} AND action = 'comment'`).length, 1, "押し直しても、コメントを二度足さない");
  assert.throws(() => dismissProposal(move.id), /もう直した札/);
  dismissProposal(finish.id);
  assert.throws(() => applyChange(finish.id), /外した直す札/);
  assert.equal(getTask(t.id)!.status, "todo", "外した札は直さない");
  assert.throws(() => taskFromProposal(move.id), /直す札です/, "直す札でタスクを作らない");
  // 次の話しかけで、どうしたかを受付に伝える
  const s2 = script([reply([text("了解")])]);
  setChatModelForTest(s2.call);
  await turn("ありがとう");
  const head = ((s2.sent[0] as { messages: { content: { text?: string }[] }[] }).messages.at(-1)!.content[0].text ?? "");
  assert.match(head, new RegExp(`#${t.seq} を直す札は、人間が押して直しました。`));
  assert.match(head, new RegExp(`#${t.seq} を直す札は、人間が外しました`));
  const view = chatView().conversation!.items.filter((i) => i.kind === "change") as Extract<ChatItemT, { kind: "change" }>[];
  assert.deepEqual(
    view.map((c) => [c.applied, c.dismissed]),
    [
      [true, false],
      [false, true],
    ]
  );
});

test("#1161 直す札: 今と同じ値は外す。変わる所が無い・無いタスク・決まりと違う入力は断る", async () => {
  reset();
  const t = createTask({ title: "R1161 同じ物", status: "todo", dueDate: "2031-07-10" }, "human");
  const same = await runChatTool("propose_change", { seq: t.seq, due_date: "2031-07-10", status: "todo" });
  assert.equal(same.isError, true);
  assert.match(same.content, /変わる所がありません/);
  const one = await runChatTool("propose_change", { seq: t.seq, due_date: "2031-07-10", title: "R1161 新しい題名" });
  assert.equal(one.isError, false);
  assert.deepEqual(one.change!.lines.map((l) => l.field), ["title"], "同じ値の期限は外す");
  assert.match((await runChatTool("propose_change", { seq: 999999, status: "done" })).content, /見つかりませんでした/);
  assert.equal((await runChatTool("propose_change", { seq: t.seq, status: "archived" })).isError, true, "片付ける(Archive)はできない");
  assert.equal((await runChatTool("propose_change", { seq: t.seq, title: "  " })).isError, true);
  assert.equal(getTask(t.id)!.title, "R1161 同じ物", "道具では直さない");
});

/**
 * #1336: 受付を秘書長に格上げする、作る順の1と2(人間が質問617で選んだ)。秘書長の判断の物差しは、クローン(#1261)の表。
 * 1(話す場と学び): get_mind・覚える札・秘書長の判断の札(「そのとおり」「違う」)・秘書長からの質問(1日に3つまで)・あなたの言葉
 * 2(守りと差): 質問の「本人だけ」・クローンの答えの「違う」・なぜ違ったか(違った物を質問の材料にする)
 * Claude API は偽のモデル(受付は setChatModelForTest、クローンは setCloneModelForTest)で受ける。本物には送らない
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { addComment, createTask, deleteTask, getTask, humanAwaitsReply, ValidationError, type Task } from "../lib/tasks";
import { answerQuestion, answerQuestionAsClone, askQuestion, listOpenQuestions, questionsForTask, type ApiQuestion } from "../lib/questions";
import { aiFeedColumn } from "../lib/aiFeed";
import { sessionView } from "../lib/aiView";
import { CHAT_TOOLS } from "../lib/chat/tools";
import { CHAT_SYSTEM } from "../lib/chat/prompt";
import { runChatTurn, setChatModelForTest, type ChatEvent, type ModelCall, type ModelReply } from "../lib/chat/turn";
import { chatView, takeDecisions, taskFromProposal, dismissProposal, type ChatItem } from "../lib/chat/store";
import { chatState } from "../lib/chat/state";
import { answerJudgment, CHIEF_TOOL_NAMES, JUDGE_ANSWER_MAX, mindText, runReceptionTool, saveNoteFromProposal } from "../lib/chat/chief";
import { hasSecret, HUMAN_NOTE_TEXT_MAX, isHumanWords, JUDGE_WHAT_MAX, NOTE_TEXT_MAX, NOTE_WHY_MAX } from "../lib/clone/chiefRules";
import { actOnNote, actOnWant, addHumanNote, getNote, listNotes, noteLine, promptNotes, proposeNotes, proposeWants, HUMAN_NOTES_READ, ADOPTED_NOTES_READ, listRuns } from "../lib/clone/store";
import {
  answerAsk,
  askDiffs,
  askNoteText,
  ASK_DIFFS_PER_RUN,
  ASK_NOTE_WHY,
  ASK_OPTIONS_MAX,
  ASK_TEXT_MAX,
  ASKS_OPEN_MAX,
  ASKS_PER_DAY,
  ASKS_SPACING_MS,
  asksRoom,
  dismissAsk,
  getAsk,
  listOpenAsks,
  openAskCount,
  proposeAsks,
} from "../lib/clone/asks";
import { answerEnabled, draftTargets, getCloneAnswer, listCloneAnswers, markCloneAnswerWrong, proposeDrafts, setKind } from "../lib/clone/drafts";
import { kindEnabled, kindKey } from "../lib/clone/outcome";
import { cloneAnswerRefusal } from "../lib/clone/guard";
import {
  asksContext,
  asksDue,
  draftsContext,
  hourlyInFlight,
  kickHourly,
  reviewContext,
  reviewStats,
  runHourlyAsks,
  setCloneModelForTest,
  startButtonRun,
  wantsContext,
} from "../lib/clone/run";
import { recordUsage } from "../lib/chat/cost";
import { ASKS_TOOLS, PROPOSE_ASKS } from "../lib/clone/tools";
import { CLONE_ASKS_SYSTEM, CLONE_DRAFTS_SYSTEM, CLONE_WANTS_SYSTEM } from "../lib/clone/prompt";
import { cloneState } from "../lib/clone/state";
import { POST as proposalPost } from "../app/api/chat/proposals/[id]/route";
import { GET as chatGet } from "../app/api/chat/route";
import { GET as asksGet } from "../app/api/clone/asks/route";
import { GET as asksCountGet } from "../app/api/clone/asks/count/route";
import { POST as askPost } from "../app/api/clone/asks/[id]/route";
import { POST as answerWrongPost } from "../app/api/clone/answers/[id]/route";
import { POST as runPost } from "../app/api/clone/run/route";
import { POST as questionsPost } from "../app/api/questions/route";

const BIZ = "claude-code:haruki";
const BIZ_Q = kindKey(`ai:${BIZ}`, "question");
const USAGE = { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
const reply = (content: unknown[], stop = "tool_use"): ModelReply => ({ content, stop_reason: stop, model: "claude-opus-5-5", usage: USAGE });
const text = (t: string) => ({ type: "text", text: t, citations: null });
const use = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input });
const throwsWith = (fn: () => unknown, re: RegExp) => assert.throws(fn, (e: unknown) => e instanceof ValidationError && re.test(e.message));

type Sent = { system: { text: string }[]; tools: { name: string }[]; messages: { role: string; content: { type: string; text?: string }[] }[] };
/** 偽のモデル。送られた形を残す */
function fake(handler: (p: Sent, i: number) => ModelReply): { call: ModelCall; sent: Sent[] } {
  const sent: Sent[] = [];
  const call: ModelCall = async (params, on) => {
    const p = JSON.parse(JSON.stringify(params)) as Sent;
    sent.push(p);
    const r = handler(p, sent.length - 1);
    for (const b of r.content) if ((b as { type: string }).type === "text") on.text((b as { text: string }).text);
    return r;
  };
  return { call, sent };
}
const firstText = (p: Sent) => p.messages[0].content[0].text ?? "";

function reset() {
  const db = getDb();
  for (const t of [
    "chat_messages",
    "chat_proposals",
    "chat_conversations",
    "chat_usage",
    "clone_wants",
    "clone_notes",
    "clone_runs",
    "clone_drafts",
    "clone_kinds",
    "clone_answers",
    "clone_asks",
  ])
    db.run(sql.raw(`DELETE FROM ${t}`));
  // 前のテストの質問を、下書きを作る物から外す
  db.run(sql`UPDATE tasks SET status = 'archived' WHERE status <> 'archived'`);
  setChatModelForTest(null);
  setCloneModelForTest(null);
}

const req = (url: string, init: { method?: string; body?: unknown; ai?: boolean } = {}) =>
  new NextRequest(`http://localhost${url}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", ...(init.ai ? { authorization: "Bearer sk-1336", "x-actor-id": "claude-code:c1336" } : {}) },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
const params = (id: number) => ({ params: Promise.resolve({ id: String(id) }) });
const card = (id: number, body: Record<string, unknown>, ai = false) => proposalPost(req(`/api/chat/proposals/${id}`, { method: "POST", body, ai }), params(id));
const withToken = async (fn: () => Promise<void>) => {
  process.env.API_TOKEN = "sk-1336";
  try {
    await fn();
  } finally {
    delete process.env.API_TOKEN;
  }
};

async function turn(t: string, now?: Date): Promise<ChatEvent[]> {
  const events: ChatEvent[] = [];
  await runChatTurn(t, (e) => events.push(e), now);
  return events;
}
/** 受付の話しかけを1回、偽のモデルで。道具を1回呼び、続けて文を返す */
async function turnWithTool(name: string, input: unknown, said = "覚えて") {
  const f = fake((_p, i) => (i === 0 ? reply([use("t1", name, input)]) : reply([text("札を出しました。")], "end_turn")));
  setChatModelForTest(f.call);
  await turn(said);
  setChatModelForTest(null);
  return f;
}
const items = (): ChatItem[] => chatView().conversation?.items ?? [];
const lastCard = <K extends ChatItem["kind"]>(kind: K) => items().filter((i): i is Extract<ChatItem, { kind: K }> => i.kind === kind).at(-1)!;
const count = (t: string) => getDb().get<{ n: number }>(sql.raw(`SELECT count(*) AS n FROM ${t}`))!.n;

/** 受付の札を、話しかけを通さずに1枚残す(conversation と発言を作ってから) */
function convId(): number {
  return getDb().get<{ id: number }>(sql`INSERT INTO chat_conversations (started_at, last_at) VALUES (${new Date().toISOString()}, ${new Date().toISOString()}) RETURNING id`)!.id;
}

let n = 0;
/** AI の質問(タスクは聞く AI の名指し) */
function ask(qText: string, options: string[], hint: Parameters<typeof askQuestion>[4] = {}): { task: Task; q: ApiQuestion } {
  const task = createTask({ title: `CS1336 質問 ${++n}`, status: "todo", assigneeType: "ai", assigneeId: BIZ }, "human");
  const q = askQuestion(task.id, qText, options, `ai:${BIZ}`, hint);
  return { task, q };
}

// ---- 表と道具 ----

test("表の形: 秘書長からの質問の表・決まりの出どころ・クローンの答えの「違う」・質問の本人だけ", () => {
  reset();
  const cols = (t: string) => getDb().all<{ name: string }>(sql.raw(`PRAGMA table_info(${t})`)).map((c) => c.name);
  for (const c of ["id", "text", "options", "why", "status", "answer", "about", "note_id", "run_id", "created_at", "answered_at"]) assert.ok(cols("clone_asks").includes(c), `clone_asks.${c}`);
  for (const c of ["source", "source_id"]) assert.ok(cols("clone_notes").includes(c), `clone_notes.${c}`);
  assert.ok(cols("clone_answers").includes("wrong_at"));
  assert.ok(cols("questions").includes("human_only"));
  // クローンが出した決まりの案は、出どころ clone のまま(案は人間が採る。前と同じ)
  const o = proposeNotes([{ text: "1回だけ出た事は出さない", why: "外された案が多い" }], null);
  assert.equal(o.added[0].source, "clone");
  assert.equal(o.added[0].status, "proposed");
});

test("受付の道具: 秘書長の3つを足しても、名前の順・strict・省ける欄は21のまま(上限24)・道具は20まで", () => {
  type Schema = { properties?: Record<string, Schema>; required?: string[]; items?: Schema; additionalProperties?: boolean };
  const optional = (s: Schema): number =>
    Object.entries(s.properties ?? {}).reduce((acc, [k, p]) => acc + ((s.required ?? []).includes(k) ? 0 : 1) + optional(p), 0) + (s.items ? optional(s.items) : 0);
  const names = CHAT_TOOLS.map((t) => t.name);
  assert.deepEqual(names, [...names].sort());
  for (const nm of ["get_mind", "propose_judgment", "propose_note"]) assert.ok(names.includes(nm), nm);
  // #1348 で振り分けと順番の札(propose_order・propose_route)を足した。省ける欄は増やしていない
  assert.deepEqual([...CHIEF_TOOL_NAMES].sort(), ["get_mind", "propose_judgment", "propose_note", "propose_order", "propose_route"]);
  const strict = CHAT_TOOLS.filter((t) => (t as { strict?: boolean }).strict === true);
  assert.ok(strict.length <= 20);
  assert.equal(
    strict.reduce((acc, t) => acc + optional(t.input_schema as unknown as Schema), 0),
    21
  );
  const tool = (nm: string) => CHAT_TOOLS.find((t) => t.name === nm) as unknown as { strict: boolean; description: string; input_schema: Schema };
  assert.deepEqual(tool("get_mind").input_schema.properties, {});
  assert.deepEqual(tool("propose_note").input_schema.required, ["text", "why"]);
  assert.deepEqual(tool("propose_judgment").input_schema.required, ["what", "pick", "why"]);
  for (const nm of ["get_mind", "propose_note", "propose_judgment"]) {
    assert.equal(tool(nm).strict, true);
    assert.equal(tool(nm).input_schema.additionalProperties, false);
  }
  assert.ok(tool("propose_note").description.includes("propose_skill"), "覚える札と頼みの札を分ける");
  assert.ok(JSON.stringify(tool("propose_note").input_schema).includes(`${NOTE_TEXT_MAX}字まで`));
  assert.ok(JSON.stringify(tool("propose_judgment").input_schema).includes(`${JUDGE_WHAT_MAX}字まで`));
  // クローンの質問の回の道具: 読む道具と propose_asks だけ。受付の札の道具は渡さない
  const asksNames = ASKS_TOOLS.map((t) => t.name);
  assert.deepEqual(asksNames, [...asksNames].sort());
  assert.ok(asksNames.includes("propose_asks") && asksNames.includes("get_task"));
  for (const nm of ["propose_task", "propose_note", "propose_judgment", "get_mind", "propose_drafts"]) assert.ok(!asksNames.includes(nm), nm);
  const asksStrict = ASKS_TOOLS.filter((t) => (t as { strict?: boolean }).strict);
  assert.ok(asksStrict.reduce((acc, t) => acc + optional((t as unknown as { input_schema: Schema }).input_schema), 0) <= 24);
  assert.deepEqual((PROPOSE_ASKS.input_schema.properties.items.items as unknown as Schema).required, ["text", "options", "why"]);
});

test("決まり文: 受付は秘書長も兼ねる。判断は札だけ・家族の代わりに決めない・本人だけには出さない・覚える札と頼みを分ける", () => {
  for (const s of [
    "人間ならどう決めるかを言う前に、get_mind で物差しを読む",
    "人間ならどう決めるかは、propose_judgment の札で示す",
    "文の返事で「人間ならこうする」と決めない。文は判断にならない",
    "判断の札は、何も変えない",
    "propose_note で覚える札を出す",
    "よく頼む事の手順は、頼みの札(propose_skill)",
    "札を出しても「覚えました」と言わない",
    "家族の事は、家族の代わりに決めない。家族の考えを推し量らず、「家族に聞く」と伝える",
    "本人だけの事には、判断の札を出さない",
    "お金が動く・外に出す(公開・送る・連絡)・家族・決まりそのもの(守る線・任せる範囲・権限)・売買・本線の向き・健康・アカウントの安全",
    "get_mind の「あなたの言葉」は、人間が自分で言った事。クローンの決まりより重く見る",
  ])
    assert.ok(CHAT_SYSTEM.includes(s), s);
  assert.ok(!/haruki|ハルキ/i.test(CHAT_SYSTEM + JSON.stringify(CHAT_TOOLS) + CLONE_ASKS_SYSTEM));
  for (const s of ["「あなたの言葉」は、クローンが出して人間が採った決まりより重く見る", "受付で覚えた・秘書長の質問への答え・秘書長の判断を直した"]) {
    assert.ok(CLONE_WANTS_SYSTEM.includes(s), `表を見直す回: ${s}`);
    assert.ok(CLONE_DRAFTS_SYSTEM.includes(s), `下書きの回: ${s}`);
    assert.ok(CLONE_ASKS_SYSTEM.includes(s), `質問の回: ${s}`);
  }
  for (const s of ["「なぜ違ったか」を聞く質問は、1回に1つまで", "本人だけの事", "家族の考え", "propose_asks を1回だけ呼んで終わる"]) assert.ok(CLONE_ASKS_SYSTEM.includes(s), s);
});

// ---- get_mind ----

test("get_mind: 決めたやりたい事(重み)と、採った決まり(あなたの言葉を先に、出どころつき)。案と外した物は出さない", async () => {
  reset();
  const empty = await runReceptionTool("get_mind", {});
  assert.equal(empty.isError, false);
  assert.ok(empty.content.includes("物差しがまだ空です"), empty.content);
  const w = proposeWants([{ text: "家族と出かける日を増やす", reason: "#12 のコメント", weight: "high" }, { text: "週末に本を読む", reason: "#13", weight: "low" }], null);
  actOnWant(w.added[0].id, { action: "decide" });
  // 2件目は案のまま(出さない)
  const cloneNote = proposeNotes([{ text: "仕事の事は家の事と分ける", why: "直された案が多い" }, { text: "採らない決まり", why: "訳" }], null);
  actOnNote(cloneNote.added[0].id, "adopt");
  const human = addHumanNote("平日の夜は家の用事を先にする", "12/11 の受付の話で、人間が言った", "chat", 7);
  const dropped = addHumanNote("外した言葉", "訳", "answer", 8);
  actOnNote(dropped.id, "drop");
  const r = await runReceptionTool("get_mind", {});
  assert.equal(r.isError, false);
  const t = r.content;
  assert.ok(t.includes("- 高: 家族と出かける日を増やす"), t);
  assert.ok(!t.includes("週末に本を読む"), "案は出さない");
  assert.ok(t.includes("【あなたの言葉・受付で覚えた】平日の夜は家の用事を先にする(12/11 の受付の話で、人間が言った)"), t);
  assert.ok(t.includes("【クローンの決まり・人間が採った】仕事の事は家の事と分ける"), t);
  assert.ok(t.indexOf("平日の夜") < t.indexOf("仕事の事は"), "あなたの言葉を先に");
  assert.ok(!t.includes("採らない決まり") && !t.includes("外した言葉"), "案と外した決まりは出さない");
  assert.equal(t, mindText());
  assert.equal(human.source, "chat");
  assert.equal(human.status, "adopted");
});

test("あなたの言葉は、クローンの決まりと別に数えて読む(クローンの20件を押し出さない)。決まり文の行に印と訳を付ける", () => {
  reset();
  const clones = proposeNotes([{ text: "クローンの決まり", why: "訳" }], null).added;
  actOnNote(clones[0].id, "adopt");
  for (let i = 0; i < HUMAN_NOTES_READ + 2; i++) addHumanNote(`人間の決まり ${i}`, "秘書長からの質問への答え", "answer", i + 1);
  const notes = promptNotes();
  assert.equal(notes.filter((x) => isHumanWords(x.source)).length, HUMAN_NOTES_READ);
  assert.equal(notes.filter((x) => x.source === "clone").length, 1, "クローンの決まりは押し出されない");
  assert.ok(ADOPTED_NOTES_READ >= 1);
  assert.equal(noteLine(notes.at(-1)!), "クローンの決まり", "クローンの決まりは前と同じ1行");
  assert.equal(noteLine(notes[0]), `【あなたの言葉・秘書長の質問への答え】人間の決まり ${HUMAN_NOTES_READ + 1}(秘書長からの質問への答え)`);
  // 4つの回の【アプリ】の文に、あなたの言葉の印が載る
  const now = new Date();
  for (const [name, ctx] of [
    ["表を見直す", wantsContext(now, "button")],
    ["ふり返り", reviewContext(now, reviewStats(now))],
    ["下書き", draftsContext(now, "button", [])],
    ["質問", asksContext(now, "button", [], 3)],
  ] as const)
    assert.ok(ctx.includes("【あなたの言葉・秘書長の質問への答え】"), name);
  // 同じ文は2つ作らない(前の物を返す)
  const again = addHumanNote(`人間の決まり 0`, "別の訳", "chat", 99);
  assert.equal(again.source, "answer");
  throwsWith(() => addHumanNote("文", "訳", "clone", null), /人間の言葉の出どころではありません/);
  throwsWith(() => addHumanNote("  ", "訳", "chat", null), /覚える文と訳を書いてください/);
  // 人間の言葉は切らない(400字まで)。訳はアプリか受付が書いた物なので、訳の長さで切る
  assert.equal(HUMAN_NOTE_TEXT_MAX, 400);
  const long = addHumanNote("あ".repeat(HUMAN_NOTE_TEXT_MAX), "い".repeat(NOTE_WHY_MAX + 10), "chat", null);
  assert.equal(long.text, "あ".repeat(HUMAN_NOTE_TEXT_MAX), "人間の言葉は、上限ちょうどまで切らずに残す");
  assert.equal(long.why.length, NOTE_WHY_MAX);
  assert.ok(long.why.endsWith("…"));
  assert.equal(long.createdBy, "human");
  throwsWith(() => addHumanNote("う".repeat(HUMAN_NOTE_TEXT_MAX + 1), "訳", "chat", null), /400字まで/);
});

// ---- 覚える札 ----

test("get_mind: あなたの言葉が長くても切らない(ほかの読む道具の2万字では止めない)", async () => {
  reset();
  const clone = proposeNotes([{ text: "最後に読むクローンの決まり", why: "訳" }], null).added[0];
  actOnNote(clone.id, "adopt");
  for (let i = 0; i < HUMAN_NOTES_READ; i++) addHumanNote(`${i} ${"長".repeat(HUMAN_NOTE_TEXT_MAX - 10)}`, "い".repeat(NOTE_WHY_MAX), "answer", i + 1);
  const r = await runReceptionTool("get_mind", {});
  assert.ok(r.content.length > 20_000, String(r.content.length));
  assert.ok(r.content.endsWith("最後に読むクローンの決まり"), "後ろのクローンの決まりまで、切らずに返す");
});

test("覚える札: 受付が出し、押すと人間の言葉として、すぐ採った決まりになる(出どころ chat・元の札の番号)。押し直しても1つ", async () => {
  reset();
  await withToken(async () => {
    await turnWithTool("propose_note", { text: "平日の夜は家の用事を先にする", why: "12/11 の受付の話で、人間が言った" }, "平日の夜は家の用事を先にして。判断として覚えて");
    const c = lastCard("note");
    assert.deepEqual([c.text, c.why, c.applied, c.dismissed], ["平日の夜は家の用事を先にする", "12/11 の受付の話で、人間が言った", false, false]);
    assert.equal(listNotes("adopted").length, 0, "押すまでは覚えない");
    assert.equal((await card(c.id, { action: "note" }, true)).status, 403, "AI の鍵は断る");
    const r = await card(c.id, { action: "note" });
    assert.equal(r.status, 200);
    const note = ((await r.json()) as { note: { id: number; source: string; sourceId: number; status: string } }).note;
    assert.deepEqual([note.source, note.sourceId, note.status], ["chat", c.id, "adopted"]);
    assert.equal(getNote(note.id)!.createdBy, "human");
    const again = ((await (await card(c.id, { action: "note" })).json()) as { note: { id: number } }).note;
    assert.equal(again.id, note.id, "押し直しても同じ決まり");
    assert.equal(listNotes("adopted", 100).length, 1);
    assert.equal(lastCard("note").applied, true);
    // 覚えた札は外せない。タスクにもならない
    assert.equal((await card(c.id, { action: "dismiss" })).status, 400);
    throwsWith(() => dismissProposal(c.id), /もう覚えた札です/);
    throwsWith(() => taskFromProposal(c.id), /覚える札です/);
    // 次の話しかけで、受付に伝える
    const convo = chatView().conversation!.id;
    assert.deepEqual(takeDecisions(convo), ["覚える札「平日の夜は家の用事を先にする」は、人間が押して覚えました。次から get_mind に出ます。"]);
    // 同じ文は、もう覚えているので出さない
    const dup = await runReceptionTool("propose_note", { text: "平日の夜は、家の用事を先にする。", why: "訳" }, { conversationId: convo });
    assert.equal(dup.isError, true);
    assert.match(dup.content, /もう覚えています/);
  });
});

test("覚える札: 外すと覚えない。外した札は押しても覚えない", async () => {
  reset();
  await turnWithTool("propose_note", { text: "朝は通知を見ない", why: "人間が言った" });
  const c = lastCard("note");
  dismissProposal(c.id);
  throwsWith(() => saveNoteFromProposal(c.id), /外した札です/);
  assert.equal(listNotes("adopted").length, 0);
  assert.equal(lastCard("note").dismissed, true);
  assert.deepEqual(takeDecisions(chatView().conversation!.id), ["覚える札「朝は通知を見ない」は、人間が外しました(覚えない)。"]);
});

test("覚える札の形: 1行・長さ・お金の額・秘密を断る。同じ返事と同じ話のまだ押されていない札も断る", async () => {
  reset();
  const run = (input: unknown, ctx = {}) => runReceptionTool("propose_note", input, ctx);
  const okNote = await run({ text: "あ".repeat(NOTE_TEXT_MAX), why: "い".repeat(NOTE_WHY_MAX) });
  assert.equal(okNote.isError, false, okNote.content);
  assert.equal(okNote.note!.text.length, NOTE_TEXT_MAX, "上限ちょうどは通す");
  const bad: [unknown, RegExp][] = [
    [{ text: "あ".repeat(NOTE_TEXT_MAX + 1), why: "訳" }, /120字まで/],
    [{ text: "文", why: "い".repeat(NOTE_WHY_MAX + 1) }, /訳\(why\)は120字まで/],
    [{ text: "1行目\n2行目", why: "訳" }, /1行で/],
    [{ text: "  ", why: "訳" }, /を書いてください/],
    [{ text: "文" }, /訳\(why\)を書いてください/],
    [{ text: "予算は5万円までにする", why: "訳" }, /お金の額/],
    [{ text: "文", why: "$30 の話" }, /お金の額/],
    [{ text: "パスワードは hunter22 にする", why: "訳" }, /パスワード・カード番号/],
    [{ text: "カード 4111 1111 1111 1111 を使う", why: "訳" }, /パスワード・カード番号/],
    [{ text: "鍵 sk-ant-api03-abcdefghij を使う", why: "訳" }, /パスワード・カード番号/],
    [null, /を書いてください/],
  ];
  for (const [input, re] of bad) {
    const r = await run(input);
    assert.equal(r.isError, true, JSON.stringify(input));
    assert.match(r.content, re, JSON.stringify(input));
    assert.ok(r.content.startsWith("覚える札を出せませんでした。"));
  }
  assert.equal(hasSecret("パスワードを変える"), false, "変える話は秘密ではない");
  assert.equal(hasSecret("電話 090-1234-5678"), false, "電話番号は秘密と見ない");
  assert.equal(hasSecret("暗証番号:1234"), true);
  assert.equal(hasSecret("口座番号 1234567"), true);
  // 同じ返事の2枚目
  const first = await run({ text: "朝は通知を見ない", why: "訳" });
  const second = await run({ text: "朝は、通知を見ない。", why: "訳" }, { earlier: [first] });
  assert.match(second.content, /この返事でもう出しています/);
  // 同じ話の、まだ押されていない札
  await turnWithTool("propose_note", { text: "夜は早く寝る", why: "訳" });
  const conv = chatView().conversation!.id;
  const third = await run({ text: "夜は早く寝る", why: "訳" }, { conversationId: conv });
  assert.match(third.content, /この話でもう出しています/);
});

// ---- 秘書長の判断の札 ----

test("判断の札: 「秘書長の判断」を札で出す。「そのとおり」は答えだけ残し、決まりは作らない。タスクは変えない。2回目は断る", async () => {
  reset();
  const tasksBefore = count("tasks");
  const logBefore = count("activity_log");
  await withToken(async () => {
    await turnWithTool("propose_judgment", { what: "土曜の午前に何をするか", pick: "家の用事を先にする", why: "覚えている事「平日の夜は家の用事を先にする」" }, "土曜はどうすると思う?");
    const c = lastCard("judgment");
    assert.deepEqual([c.what, c.pick, c.why, c.verdict, c.answer], ["土曜の午前に何をするか", "家の用事を先にする", "覚えている事「平日の夜は家の用事を先にする」", null, null]);
    assert.equal((await card(c.id, { action: "agree" }, true)).status, 403, "AI の鍵は断る");
    const r = await card(c.id, { action: "agree" });
    assert.equal(r.status, 200);
    const j = ((await r.json()) as { judgment: { verdict: string; note: unknown } }).judgment;
    assert.deepEqual([j.verdict, j.note], ["agreed", null]);
    assert.equal(lastCard("judgment").verdict, "agreed");
    assert.equal(listNotes("adopted").length, 0, "そのとおりは、決まりを作らない");
    assert.equal((await card(c.id, { action: "differ", text: "やっぱり違う" })).status, 400, "答えるのは1回だけ");
    assert.equal((await card(c.id, { action: "dismiss" })).status, 400, "判断の札は外さない");
    throwsWith(() => taskFromProposal(c.id), /秘書長の判断の札です/);
    assert.deepEqual(takeDecisions(chatView().conversation!.id), ["秘書長の判断「土曜の午前に何をするか」(「家の用事を先にする」)に、人間は「そのとおり」と答えました。"]);
  });
  assert.equal(count("tasks"), tasksBefore, "判断の札はタスクを作らない");
  assert.equal(count("activity_log"), logBefore, "判断の札はタスクの履歴も変えない");
});

test("判断の札: 「違う」で書いた「本当はどうするか」は、採った決まりになる(出どころ judgment・訳に元の判断)。書かなければ作らない", async () => {
  reset();
  await turnWithTool("propose_judgment", { what: "土曜の午前に何をするか", pick: "家の用事を先にする", why: "覚えている事" });
  const c1 = lastCard("judgment");
  const v1 = answerJudgment(c1.id, "differ", "  土曜の午前は\n 自分の勉強にあてる ");
  assert.equal(v1.verdict, "differed");
  assert.equal(v1.answer, "土曜の午前は 自分の勉強にあてる");
  assert.deepEqual([v1.note!.source, v1.note!.sourceId, v1.note!.text, v1.note!.why], [
    "judgment",
    c1.id,
    "土曜の午前は 自分の勉強にあてる",
    "秘書長の判断「土曜の午前に何をするか → 家の用事を先にする」と違った",
  ]);
  assert.equal(lastCard("judgment").answer, "土曜の午前は 自分の勉強にあてる");
  assert.equal(noteLine(v1.note!), "【あなたの言葉・秘書長の判断を直した】土曜の午前は 自分の勉強にあてる(秘書長の判断「土曜の午前に何をするか → 家の用事を先にする」と違った)");
  assert.ok(mindText().includes("【あなたの言葉・秘書長の判断を直した】土曜の午前は 自分の勉強にあてる"), "get_mind でも、あなたの言葉");
  assert.deepEqual(takeDecisions(chatView().conversation!.id), [
    "秘書長の判断「土曜の午前に何をするか」(「家の用事を先にする」)に、人間は「違う」と答えました。本当は「土曜の午前は 自分の勉強にあてる」です。覚える事に足しました。",
  ]);
  await turnWithTool("propose_judgment", { what: "日曜の夜に何をするか", pick: "早く寝る", why: "訳" });
  const c2 = lastCard("judgment");
  const before = listNotes("adopted", 100).length;
  const v2 = answerJudgment(c2.id, "differ", "   ");
  assert.deepEqual([v2.verdict, v2.answer, v2.note], ["differed", null, null]);
  assert.equal(listNotes("adopted", 100).length, before, "書かなければ決まりは作らない");
  throwsWith(() => answerJudgment(c2.id, "agree", ""), /もう答えてあります/);
  await turnWithTool("propose_judgment", { what: "月曜の朝に何をするか", pick: "メールを見る前に予定を見る", why: "訳" });
  const c3 = lastCard("judgment");
  throwsWith(() => dismissProposal(c3.id), /秘書長の判断の札は外せません/);
  assert.equal(lastCard("judgment").verdict, null, "答える前の判断の札も、外さない");
  throwsWith(() => answerJudgment(c3.id, "maybe", ""), /agree\(そのとおり\)か differ\(違う\)/);
  throwsWith(() => answerJudgment(c3.id, "differ", "あ".repeat(JUDGE_ANSWER_MAX + 1)), /300字まで/);
  const said = `${"あ".repeat(JUDGE_ANSWER_MAX - 4)}の時だけ`;
  const long = answerJudgment(c3.id, "differ", said);
  assert.equal(long.note!.text, said, "300字の「本当はどうするか」を、切らずに決まりにする");
  assert.ok(noteLine(long.note!).includes(said), "決まり文にも、全部渡す");
  throwsWith(() => answerJudgment(999999, "agree", ""), /秘書長の判断の札が見つかりません/);
  throwsWith(() => saveNoteFromProposal(c3.id), /覚える札が見つかりません/);
});

test("判断の札の形: 長さ・1行・お金の額を断る。同じ事の判断を、同じ返事と同じ話の答えの無い札で重ねない", async () => {
  reset();
  const run = (input: unknown, ctx = {}) => runReceptionTool("propose_judgment", input, ctx);
  for (const [input, re] of [
    [{ what: "あ".repeat(JUDGE_WHAT_MAX + 1), pick: "選ぶ", why: "訳" }, /80字まで/],
    [{ what: "決める事", pick: "1行目\n2行目", why: "訳" }, /1行で/],
    [{ what: "決める事", pick: "3万円の方にする", why: "訳" }, /お金の額/],
    [{ what: "決める事", pick: "選ぶ" }, /訳\(why\)を書いてください/],
  ] as [unknown, RegExp][]) {
    const r = await run(input);
    assert.equal(r.isError, true);
    assert.match(r.content, re);
    assert.ok(r.content.startsWith("秘書長の判断の札を出せませんでした。"));
  }
  const ok1 = await run({ what: "あ".repeat(JUDGE_WHAT_MAX), pick: "選ぶ", why: "訳" });
  assert.equal(ok1.isError, false);
  assert.match((await run({ what: "あ".repeat(JUDGE_WHAT_MAX), pick: "別の物", why: "訳" }, { earlier: [ok1] })).content, /この返事でもう出しています/);
  await turnWithTool("propose_judgment", { what: "夕飯をどうするか", pick: "家で作る", why: "訳" });
  const conv = chatView().conversation!.id;
  assert.match((await run({ what: "夕飯をどうするか", pick: "外で食べる", why: "訳" }, { conversationId: conv })).content, /まだ答えがありません/);
  answerJudgment(lastCard("judgment").id, "agree", "");
  assert.equal((await run({ what: "夕飯をどうするか", pick: "外で食べる", why: "訳" }, { conversationId: conv })).isError, false, "答えた後は出し直せる");
});

// ---- 秘書長からの質問 ----

/** 質問の回を、偽のモデルで1回動かす(ボタン) */
async function asksRun(itemsOf: (first: string) => unknown[], now = new Date()) {
  const f = fake((p) => reply([use("a", "propose_asks", { items: itemsOf(firstText(p)) })]));
  setCloneModelForTest(f.call);
  const { run, done } = startButtonRun(now, "asks");
  const out = run.status === "running" ? await done : run;
  setCloneModelForTest(null);
  return { run: out, sent: f.sent };
}
const q = (t: string, options: string[] = [], extra: Record<string, unknown> = {}) => ({ text: t, options, why: "やりたい事「家族と出かける日を増やす」で迷った", ...extra });

test("質問の回: 1日に3つまで(アプリが数える)。多い分は外し、2回目のボタンは動かさない。答えていない物も3つまで", async () => {
  reset();
  assert.deepEqual([ASKS_PER_DAY, ASKS_OPEN_MAX], [3, 3]);
  const t0 = new Date("2026-12-11T01:00:00Z");
  const { run, sent } = await asksRun(() => [q("仕事と家の用事が重なった時、どちらを先にしますか", ["仕事", "家の用事"]), q("質問2"), q("質問3"), q("質問4"), q("質問5")], t0);
  assert.equal(run.status, "ok", run.error ?? "");
  assert.equal(run.kind, "asks");
  assert.equal(sent[0].system[0].text, CLONE_ASKS_SYSTEM);
  assert.deepEqual(
    sent[0].tools.map((t) => t.name),
    ASKS_TOOLS.map((t) => t.name)
  );
  assert.match(firstText(sent[0]), /^【アプリ】今は .* です。人間が「質問を作る」を押した回です。\n今回作ってよい数: 3件/);
  assert.equal(run.summary, "質問を3件作りました。1日の上限を越える質問を2件外しました。読む道具を0回使いました。");
  assert.equal(openAskCount(), 3);
  assert.deepEqual(listOpenAsks()[0].options, ["仕事", "家の用事"]);
  assert.equal(asksRoom(t0), 0);
  // 2回目のボタン: Claude API を呼ばずに、止めた記録だけ残す
  const again = await asksRun(() => [q("質問6")], new Date(t0.getTime() + 60_000));
  assert.equal(again.run.status, "skipped");
  assert.match(again.run.error ?? "", /答えていない質問が3つあります/);
  assert.equal(again.sent.length, 0, "費用を使わない");
  // 答えても、24時間の内は3つまで
  for (const a of listOpenAsks()) dismissAsk(a.id);
  assert.equal(asksRoom(new Date(t0.getTime() + 3_600_000)), 0);
  const third = await asksRun(() => [q("質問7")], new Date(t0.getTime() + 3_600_000));
  assert.match(third.run.error ?? "", /この24時間に、質問を3つ作りました/);
  // 24時間たてば、また作れる
  assert.equal(asksRoom(new Date(t0.getTime() + 24 * 3_600_000 + 60_000)), 3);
  // proposeAsks 自身も上限で外す(決まり文の数を読み違えても越えない)
  const o = proposeAsks([q("直に1"), q("直に2")], [], null, new Date(t0.getTime() + 3_600_000));
  assert.deepEqual([o.added.length, o.capped], [0, 2]);
});

test("質問の上限: 24時間より前に作った質問でも、答えていない物が3つあれば作らない。1つ閉じれば1つ作れる", async () => {
  reset();
  const t0 = new Date("2026-12-11T01:00:00Z");
  proposeAsks([q("前の1"), q("前の2"), q("前の3")], [], null, t0);
  const later = new Date(t0.getTime() + 30 * 3_600_000);
  assert.equal(openAskCount(), 3);
  assert.equal(asksRoom(later), 0, "24時間たっても、答えていない物が3つ");
  const skipped = await asksRun(() => [q("作らないはず")], later);
  assert.equal(skipped.run.status, "skipped");
  assert.match(skipped.run.error ?? "", /答えていない質問が3つあります/);
  assert.deepEqual(proposeAsks([q("直に作る")], [], null, later).capped, 1);
  dismissAsk(listOpenAsks()[0].id);
  assert.equal(asksRoom(later), 1, "1つ閉じれば、1つ作れる");
  const o = proposeAsks([q("新しい1"), q("新しい2")], [], null, later);
  assert.deepEqual([o.added.length, o.capped], [1, 1]);
});

test("質問の形: 文・選択肢(0〜4個)・訳の長さ、お金の額と秘密、前と同じ質問を外す", () => {
  reset();
  const now = new Date();
  const o = proposeAsks(
    [
      q("あ".repeat(ASK_TEXT_MAX + 1)),
      q("選択肢が多い", ["1", "2", "3", "4", "5"]),
      q("選択肢が長い", ["あ".repeat(41)]),
      q("同じ選択肢", ["はい", "はい"]),
      q("お金の話", [], { why: "5万円の話" }),
      q("鍵の話 sk-ant-api03-abcdefghijk"),
      q("違いの番号が無い", [], { diff: 1 }),
      { text: "訳が無い", options: [] },
      "文字",
    ],
    [],
    null,
    now
  );
  assert.deepEqual([o.added.length, o.invalid, o.duplicate, o.capped], [0, 9, 0, 0]);
  const ok = proposeAsks([q("あ".repeat(ASK_TEXT_MAX), Array.from({ length: ASK_OPTIONS_MAX }, (_, i) => `選択肢${i}`)), q("書いて答える質問")], [], null, now);
  assert.equal(ok.added.length, 2, "上限ちょうどと、選択肢の無い質問は通す");
  const dup = proposeAsks([q("書いて答える 質問。")], [], null, now);
  assert.deepEqual([dup.added.length, dup.duplicate], [0, 1], "前と同じ質問は外す");
});

test("なぜ違ったか: 下書きと違う答え・判断の「違う」を材料に渡す。1回に1つまで。同じ違いは二度聞かない", async () => {
  reset();
  // クローンの下書きと違う答え(ほかの答え)
  const a = ask("一覧の並びはどちらにしますか", ["新しい順", "古い順"]);
  proposeDrafts([{ target: "question", id: a.q.id, option: 1, reason: "前に同じ形で決めた" }], draftTargets(), null);
  answerQuestion(a.q.id, "古い順", "human");
  // 秘書長の判断に「違う」
  await turnWithTool("propose_judgment", { what: "夕飯をどうするか", pick: "家で作る", why: "訳" });
  answerJudgment(lastCard("judgment").id, "differ", "外で食べる");
  const diffs = askDiffs();
  assert.equal(diffs.length, 2);
  assert.ok(diffs.some((d) => d.about.startsWith("draft:") && d.line.includes("質問「一覧の並びはどちらにしますか」") && d.line.includes("クローンの下書き「新しい順」 → 人間「古い順」(ほかの答え)")), JSON.stringify(diffs));
  assert.ok(diffs.some((d) => d.about.startsWith("judgment:") && d.line.includes("秘書長「家で作る」 → 人間「違う」(本当は「外で食べる」)")), JSON.stringify(diffs));
  const draftDiff = diffs.find((d) => d.about.startsWith("draft:"))!;
  const { sent } = await asksRun((first) => {
    const m = /\[違い (\d+)\] [^\n]*一覧の並び/.exec(first);
    const k = m ? Number(m[1]) : 0;
    return [q("一覧の並びで古い順にした決め手は何ですか", [], { diff: k }), q("もう1つの違いも聞く", [], { diff: k === 1 ? 2 : 1 }), q("ふつうの質問")];
  });
  const first = firstText(sent[0]);
  assert.ok(first.includes(`[違い ${draftDiff.n}] `), first);
  assert.equal(ASK_DIFFS_PER_RUN, 1);
  const open = listOpenAsks();
  assert.deepEqual(
    open.map((x) => [x.text, x.about]),
    [
      ["一覧の並びで古い順にした決め手は何ですか", draftDiff.about],
      ["ふつうの質問", null],
    ],
    "なぜ違ったかは1回に1つまで(2つ目は外す)"
  );
  assert.ok(!askDiffs().some((d) => d.about === draftDiff.about), "聞いた違いは、次の材料に出さない");
  assert.equal(askDiffs().length, 1);
  // 判断の違いも、聞いた後は材料に出さない
  const judged = askDiffs()[0];
  assert.ok(judged.about.startsWith("judgment:"));
  getDb().run(sql`INSERT INTO clone_asks (text, why, status, about, created_at) VALUES ('判断の違いを聞いた', '訳', 'open', ${judged.about}, ${new Date().toISOString()})`);
  assert.equal(askDiffs().length, 0);
});

test("答える: 「問い → 答え」の決まり(出どころ answer)になる。今は答えない: 決まりは作らない。閉じた物に答え直さない", () => {
  reset();
  const now = new Date();
  const o = proposeAsks([q("仕事と家の用事が重なった時、どちらを先にしますか", ["仕事", "家の用事"]), q("週末の朝は何をしますか")], [], null, now);
  const [a1, a2] = o.added;
  const done = answerAsk(a1.id, "家の用事");
  assert.equal(done.status, "answered");
  assert.equal(done.answer, "家の用事");
  const note = getNote(done.noteId!)!;
  assert.deepEqual([note.text, note.why, note.source, note.sourceId, note.status], [
    "仕事と家の用事が重なった時、どちらを先にしますか → 家の用事",
    ASK_NOTE_WHY,
    "answer",
    a1.id,
    "adopted",
  ]);
  throwsWith(() => answerAsk(a1.id, "仕事"), /もう答えた質問です/);
  throwsWith(() => dismissAsk(a1.id), /もう答えた質問です/);
  throwsWith(() => answerAsk(a2.id, "  "), /選択肢を押すか、答えを書いてください/);
  throwsWith(() => answerAsk(a2.id, "あ".repeat(301)), /300字まで/);
  const before = listNotes("adopted", 100).length;
  assert.equal(dismissAsk(a2.id).status, "dismissed");
  assert.equal(dismissAsk(a2.id).status, "dismissed", "2回押しても同じ");
  assert.equal(listNotes("adopted", 100).length, before, "今は答えないは、決まりを作らない");
  throwsWith(() => answerAsk(a2.id, "家の用事"), /今は答えない/);
  throwsWith(() => answerAsk(999999, "家の用事"), /見つかりませんでした/);
  assert.equal(openAskCount(), 0);
  // 答えは切らない。切るのは問いだけ(あなたの言葉の400字に収める)
  const short = askNoteText("い".repeat(200), "家の用事を先にする");
  assert.equal(short, `${"い".repeat(200)} → 家の用事を先にする`, "収まる時は、問いも切らない");
  const answer300 = `${"う".repeat(297)}にする`;
  assert.equal(answer300.length, 300);
  const t = askNoteText("い".repeat(200), answer300);
  assert.ok(t.endsWith(` → ${answer300}`), "300字の答えは全部残す");
  assert.equal(t.length, HUMAN_NOTE_TEXT_MAX, String(t.length));
  assert.ok(t.startsWith(`${"い".repeat(96)}…`), "問いを、残りの長さまで切る");
  const tiny = askNoteText("い".repeat(200), "う".repeat(390));
  assert.ok(tiny.startsWith(`${"い".repeat(19)}… → `), "問いは20字までは残す");
});

test("答え(300字): 秘書長の質問の答えを切らずに決まりにする。秘密は断り、お金の額は断らない", () => {
  reset();
  const now = new Date();
  const [a1, a2, a3] = proposeAsks([q("仕事と家の用事が重なった時、どちらを先にしますか"), q("出費の決め方を教えてください"), q("ログインの決め方を教えてください")], [], null, now).added;
  const answer300 = `${"家の用事".repeat(74)}を先に`;
  assert.equal(answer300.length, 299);
  const done = answerAsk(a1.id, `${answer300}。`);
  const note = getNote(done.noteId!)!;
  assert.equal(note.text, `仕事と家の用事が重なった時、どちらを先にしますか → ${answer300}。`, "答えを全部残す");
  assert.equal(done.answer, `${answer300}。`);
  // お金の額は、人間の決め方の言葉として残す
  const money = answerAsk(a2.id, "1万円以上は聞いて");
  assert.equal(getNote(money.noteId!)!.text, "出費の決め方を教えてください → 1万円以上は聞いて");
  // 秘密は断り、質問は開いたまま
  for (const bad of ["パスワードは hunter22 にする", "カード 4111 1111 1111 1111 を使う", "口座番号 1234567 に振り込む", "鍵は sk-ant-api03-abcdefghij"]) {
    throwsWith(() => answerAsk(a3.id, bad), /パスワード・カード番号・口座番号・鍵らしき物があります/);
  }
  assert.equal(getAsk(a3.id)!.status, "open", "断った時は、答えた事にしない");
  assert.equal(listNotes("adopted", 100).length, 2);
});

test("判断の「違う」で書いた文: 秘密は断り(答えた事にしない)、お金の額は断らない", async () => {
  reset();
  await turnWithTool("propose_judgment", { what: "買い物をどうするか", pick: "今週まとめて買う", why: "訳" });
  const c1 = lastCard("judgment");
  throwsWith(() => answerJudgment(c1.id, "differ", "暗証番号:1234 で払う"), /パスワード・カード番号・口座番号・鍵らしき物があります/);
  assert.equal(lastCard("judgment").verdict, null, "断った時は、答えた事にしない");
  assert.equal(listNotes("adopted", 100).length, 0);
  const v = answerJudgment(c1.id, "differ", "5千円までなら、その場で買う");
  assert.equal(v.note!.text, "5千円までなら、その場で買う");
});

test("クローンの決まりと同じ文を人間が言ったら、人間が確かめた事として、出どころと訳を人間の言葉に替える", async () => {
  reset();
  const proposed = proposeNotes([{ text: "朝は通知を見ない", why: "直された案が多い" }], null).added[0];
  actOnNote(proposed.id, "adopt");
  assert.equal(getNote(proposed.id)!.source, "clone");
  // 覚える札は出せる(あなたの言葉ではまだ覚えていない)。押すと、同じ決まりの出どころが chat になる
  await turnWithTool("propose_note", { text: "朝は、通知を見ない。", why: "12/11 の受付の話で、人間が言った" });
  const c = lastCard("note");
  const saved = saveNoteFromProposal(c.id);
  assert.equal(saved.id, proposed.id, "2つ目は作らない");
  assert.deepEqual([saved.source, saved.sourceId, saved.why, saved.text, saved.createdBy], ["chat", c.id, "12/11 の受付の話で、人間が言った", "朝は通知を見ない", "clone"]);
  assert.equal(listNotes("adopted", 100).length, 1);
  assert.ok(promptNotes()[0].source === "chat" && noteLine(promptNotes()[0]).startsWith("【あなたの言葉・受付で覚えた】"));
  // あなたの言葉で覚えた後は、同じ札を出さない。人間の言葉どうしは替えない
  const dup = await runReceptionTool("propose_note", { text: "朝は通知を見ない", why: "訳" });
  assert.match(dup.content, /もう覚えています/);
  const again = addHumanNote("朝は通知を見ない", "別の訳", "answer", 99);
  assert.deepEqual([again.id, again.source, again.why], [proposed.id, "chat", "12/11 の受付の話で、人間が言った"]);
});

test("なぜ違ったか: 聞いた違いは、数を絞る前に外す(新しい30件を聞いた後も、古い5件が出る)", () => {
  reset();
  const t = createTask({ title: "CS1336 違いの数", status: "todo", assigneeType: "ai", assigneeId: BIZ }, "human");
  const base = Date.now() - 2 * 86_400_000;
  const ids: number[] = [];
  for (let i = 0; i < 35; i++) {
    const at = new Date(base + i * 60_000).toISOString();
    const r = getDb().get<{ id: number }>(sql`INSERT INTO clone_drafts (target_kind, target_id, task_id, ai, draft, reason, status, human_choice, created_at, resolved_at)
      VALUES ('question', ${String(900000 + i)}, ${t.id}, ${`ai:${BIZ}`}, ${JSON.stringify({ answer: "A", option: 1 })}, '訳', 'other', 'B', ${at}, ${at}) RETURNING id`)!;
    ids.push(r.id);
  }
  // 新しい30件は、もう聞いた
  for (const id of ids.slice(5)) getDb().run(sql`INSERT INTO clone_asks (text, why, status, about, created_at) VALUES (${`聞いた ${id}`}, '訳', 'dismissed', ${`draft:${id}`}, ${new Date().toISOString()})`);
  const diffs = askDiffs();
  assert.deepEqual(
    diffs.map((d) => d.about),
    ids
      .slice(0, 5)
      .reverse()
      .map((id) => `draft:${id}`),
    "まだ聞いていない古い5件が、新しい順に出る"
  );
});

test("毎時の質問の回: 20時間に1回まで・この24時間に3つ未満・答えていない物が3つ未満・材料がある時だけ動く", async () => {
  reset();
  const t0 = new Date("2026-12-11T03:00:00Z");
  // 週の回は済んだ事にする(毎時の確かめで、週の回を動かさない)
  for (const kind of ["review", "wants"])
    getDb().run(sql`INSERT INTO clone_runs (kind, trigger, status, started_at, finished_at) VALUES (${kind}, 'weekly', 'ok', ${t0.toISOString()}, ${t0.toISOString()})`);
  assert.equal(asksDue(t0), false, "材料が無い時は動かない");
  const w = proposeWants([{ text: "家族と出かける日を増やす", reason: "#12", weight: "high" }], null);
  actOnWant(w.added[0].id, { action: "decide" });
  assert.equal(asksDue(t0), true);
  assert.equal(kickHourly(t0), false, "テストの中では自分から動かない");
  const f = fake(() => reply([use("a", "propose_asks", { items: [q("毎時の質問")] })]));
  setCloneModelForTest(f.call);
  assert.equal(kickHourly(t0, { evenInTests: true }), true);
  await hourlyInFlight();
  const run = listRuns(1)[0];
  assert.deepEqual([run.kind, run.trigger, run.status], ["asks", "hourly", "ok"]);
  assert.match(firstText(f.sent[0]), /毎時の確かめで動いた、質問を作る回です/);
  assert.equal(openAskCount(), 1);
  // 20時間の内は動かない。過ぎれば動く(時間は数で書く。定数と比べると、定数を変えても気付かない)
  assert.equal(ASKS_SPACING_MS, 20 * 3_600_000);
  assert.equal(asksDue(new Date(t0.getTime() + 19 * 3_600_000)), false, "19時間後は動かない");
  assert.equal(asksDue(new Date(t0.getTime() + 20 * 3_600_000 - 60_000)), false);
  assert.equal(asksDue(new Date(t0.getTime() + 20 * 3_600_000 + 60_000)), true);
  assert.equal(kickHourly(new Date(t0.getTime() + 3_600_000), { evenInTests: true }), false, "1時間後は動かない");
  // 答えていない物が3つなら動かない
  proposeAsks([q("足した1"), q("足した2")], [], null, t0);
  assert.equal(openAskCount(), 3);
  assert.equal(asksDue(new Date(t0.getTime() + 25 * 3_600_000)), false, "答えていない物が3つ");
  for (const a of listOpenAsks()) dismissAsk(a.id);
  assert.equal(asksDue(new Date(t0.getTime() + 21 * 3_600_000)), false, "24時間の内に3つ作った");
  assert.equal(asksDue(new Date(t0.getTime() + 25 * 3_600_000)), true);
  setCloneModelForTest(null);
});

test("毎時の質問の回: 鍵が無い・上限の時は動かさず、止めた記録は24時間に1つだけ。止めた記録は20時間の間隔に数えない", async () => {
  reset();
  const t0 = new Date("2026-12-12T03:00:00Z");
  const w = proposeWants([{ text: "家族と出かける日を増やす", reason: "#12", weight: "high" }], null);
  actOnWant(w.added[0].id, { action: "decide" });
  // クローンの月の上限に近い(偽のモデルは置いたまま。鍵の有無ではなく、上限で止める)
  setCloneModelForTest(fake(() => reply([use("a", "propose_asks", { items: [q("動かないはず")] })])).call);
  recordUsage({ at: t0.toISOString(), conversationId: null, model: "claude-opus-5-5", tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, usd: 49, source: "clone" });
  const first = await runHourlyAsks(t0);
  assert.equal(first.length, 1);
  assert.deepEqual([first[0].kind, first[0].trigger, first[0].status], ["asks", "hourly", "skipped"]);
  assert.deepEqual(await runHourlyAsks(new Date(t0.getTime() + 3_600_000)), [], "24時間の内は、止めた記録を足さない");
  assert.equal((await runHourlyAsks(new Date(t0.getTime() + 25 * 3_600_000))).length, 1, "24時間たてば、また1つ残す");
  assert.equal(openAskCount(), 0);
  assert.equal(asksDue(new Date(t0.getTime() + 25 * 3_600_000 + 60_000)), true, "止めた記録は、20時間の間隔に数えない");
  getDb().run(sql`DELETE FROM chat_usage`);
  setCloneModelForTest(null);
});

test("質問の口: 人間だけ(AI の鍵は 403)。答える・今は答えない・数・受付の窓の状態・質問を作るボタン", async () => {
  reset();
  await withToken(async () => {
    const o = proposeAsks([q("一つ目"), q("二つ目", ["はい", "いいえ"])], [], null, new Date());
    const [a1, a2] = o.added;
    assert.equal((await asksGet(req("/api/clone/asks", { ai: true }))).status, 403);
    assert.equal((await asksCountGet(req("/api/clone/asks/count", { ai: true }))).status, 403);
    assert.equal((await askPost(req(`/api/clone/asks/${a1.id}`, { method: "POST", body: { action: "answer", answer: "はい" }, ai: true }), params(a1.id))).status, 403);
    assert.equal(getAsk(a1.id)!.status, "open");
    assert.deepEqual(await (await asksCountGet(req("/api/clone/asks/count"))).json(), { open: 2 });
    const list = (await (await asksGet(req("/api/clone/asks"))).json()) as { asks: { id: number }[]; count: number };
    assert.deepEqual([list.asks.map((x) => x.id), list.count], [[a1.id, a2.id], 2]);
    const st = (await (await chatGet(req("/api/chat"))).json()) as { chief: { asks: { id: number }[]; limits: { askAnswer: number; judgeAnswer: number } } };
    assert.deepEqual(
      st.chief.asks.map((x) => x.id),
      [a1.id, a2.id]
    );
    assert.deepEqual(st.chief.limits, { askAnswer: 300, judgeAnswer: JUDGE_ANSWER_MAX });
    const ans = await askPost(req(`/api/clone/asks/${a2.id}`, { method: "POST", body: { action: "answer", answer: "はい" } }), params(a2.id));
    assert.equal(ans.status, 200);
    assert.deepEqual(((await ans.json()) as { count: number }).count, 1);
    const dis = await askPost(req(`/api/clone/asks/${a1.id}`, { method: "POST", body: { action: "dismiss" } }), params(a1.id));
    assert.deepEqual([dis.status, ((await dis.json()) as { ask: { status: string } }).ask.status], [200, "dismissed"]);
    assert.equal((await askPost(req(`/api/clone/asks/${a1.id}`, { method: "POST", body: { action: "answer", answer: "はい" } }), params(a1.id))).status, 400);
    assert.equal((await askPost(req(`/api/clone/asks/${a1.id}`, { method: "POST", body: { action: "maybe" } }), params(a1.id))).status, 400);
    assert.equal((await askPost(req(`/api/clone/asks/0`, { method: "POST", body: { action: "dismiss" } }), params(0))).status, 400);
    assert.equal(chatState().chief.asks.length, 0);
    // 質問を作るボタン: kind=asks。AI の鍵は 403
    assert.equal((await runPost(req("/api/clone/run", { method: "POST", body: { kind: "asks" }, ai: true }))).status, 403);
    setCloneModelForTest(fake(() => reply([use("a", "propose_asks", { items: [] })])).call);
    const r = await runPost(req("/api/clone/run", { method: "POST", body: { kind: "asks" } }));
    assert.equal(r.status, 202);
    for (let i = 0; i < 50 && listRuns(1)[0].status === "running"; i++) await new Promise((ok) => setTimeout(ok, 10));
    setCloneModelForTest(null);
    assert.deepEqual([listRuns(1)[0].kind, listRuns(1)[0].summary], ["asks", "質問を0件作りました。読む道具を0回使いました。"]);
    // クローンの画面の数
    const cs = cloneState();
    assert.deepEqual([cs.asks.open, cs.asks.made24h, cs.asks.perDay], [0, 2, 3]);
    assert.equal(cs.asks.recent.length, 2);
  });
});

// ---- 本人だけ ----

test("本人だけ: 質問に残り、AI の画面と質問の一覧に出る。真偽の値だけを受ける。付けなければ false", () => {
  reset();
  const a = ask("この請求を払ってよいですか", ["払う", "まだ"], { humanOnly: true });
  assert.equal(a.q.humanOnly, true);
  assert.equal(listOpenQuestions().find((x) => x.id === a.q.id)!.humanOnly, true);
  assert.equal(questionsForTask(a.task.id)[0].humanOnly, true);
  const msg = aiFeedColumn(BIZ, "事業AI")
    .threads.flatMap((t) => t.messages)
    .find((m) => m.question?.id === a.q.id);
  assert.equal(msg!.question!.humanOnly, true);
  const b = ask("どちらの色にしますか", ["青", "赤"]);
  assert.equal(b.q.humanOnly, false);
  assert.equal(ask("どちらにしますか", ["A", "B"], { humanOnly: false }).q.humanOnly, false);
  const t = createTask({ title: "CS1336 本人だけの形", status: "todo", assigneeType: "ai", assigneeId: BIZ }, "human");
  throwsWith(() => askQuestion(t.id, "質問です", ["A", "B"], `ai:${BIZ}`, { humanOnly: "true" }), /human_only は true か false/);
  throwsWith(() => askQuestion(t.id, "質問です", ["A", "B"], `ai:${BIZ}`, { humanOnly: 1 }), /human_only は true か false/);
  assert.equal(getTask(t.id)!.status, "todo", "断った時は判断待ちにしない");
});

test("本人だけ: クローンは下書きを作らず、任せた種類でも答えない(守りのコードで断る)。断る言葉は続けて見る", () => {
  reset();
  const plain = ask("一覧の並びはどちらにしますか", ["新しい順", "古い順"]);
  const only = ask("一覧の並びはどちらにしますか(家族と決める)", ["新しい順", "古い順"], { humanOnly: true });
  const targets = draftTargets(100);
  assert.ok(targets.some((x) => x.id === plain.q.id));
  assert.ok(!targets.some((x) => x.target === "question" && x.id === only.q.id), "本人だけの質問には、下書きを作らない");
  proposeDrafts([{ target: "question", id: plain.q.id, option: 1, reason: "訳" }], targets, null);
  setKind(BIZ_Q, "enable");
  throwsWith(() => answerQuestionAsClone(only.q.id, "新しい順", "訳", () => true), /「本人だけ」の質問です/);
  assert.equal(listOpenQuestions().some((x) => x.id === only.q.id), true, "答えずに残る");
  assert.equal(cloneAnswerRefusal({ text: "どちら", options: ["A", "B"], humanOnly: true }, "A"), "「本人だけ」の質問です。クローンと秘書長は答えません");
  assert.equal(cloneAnswerRefusal({ text: "どちら", options: ["A", "B"], humanOnly: false }, "A"), null);
  assert.match(cloneAnswerRefusal({ text: "本番に出しますか", options: ["A", "B"], humanOnly: false }, "A") ?? "", /本番/, "断る言葉は置き換えない");
  // 回の外から、本人だけの質問の下書きに答えさせても断る(下書きは人間に残す)
  getDb().run(sql`INSERT INTO clone_drafts (target_kind, target_id, task_id, ai, draft, reason, status, created_at)
    VALUES ('question', ${String(only.q.id)}, ${only.task.id}, ${`ai:${BIZ}`}, ${JSON.stringify({ answer: "新しい順", option: 1 })}, '訳', 'pending', ${new Date().toISOString()})`);
  const d = getDb().get<{ id: number }>(sql`SELECT id FROM clone_drafts WHERE task_id = ${only.task.id}`)!;
  const draft = { id: d.id, target: "question", targetId: String(only.q.id), taskId: only.task.id, ai: `ai:${BIZ}`, body: { answer: "新しい順", option: 1 }, reason: "訳", status: "pending", humanChoice: null, held: null, runId: null, createdAt: "", resolvedAt: null } as const;
  const r = answerEnabled([draft as unknown as Parameters<typeof answerEnabled>[0][number]], null);
  assert.deepEqual(r, { answered: 0, held: 1 });
  assert.match(getDb().get<{ held: string }>(sql`SELECT held FROM clone_drafts WHERE id = ${d.id}`)!.held, /本人だけ/);
});

test("本人だけ: 道具の口(REST)と MCP は human_only の名前で受ける。3つの画面が印を出す", async () => {
  reset();
  await withToken(async () => {
    const t = createTask({ title: "CS1336 REST", status: "todo", assigneeType: "ai", assigneeId: "claude-code:c1336" }, "human");
    const post = (body: Record<string, unknown>) => questionsPost(req("/api/questions", { method: "POST", body, ai: true }));
    assert.equal((await post({ taskId: t.id, text: "質問", options: ["A", "B"], human_only: "yes" })).status, 400);
    const r = await post({ taskId: t.id, text: "質問", options: ["A", "B"], human_only: true });
    assert.equal(r.status, 201);
    assert.equal(((await r.json()) as { question: { humanOnly: boolean } }).question.humanOnly, true);
  });
  const mcp = fs.readFileSync(path.join(process.cwd(), "app/api/mcp/route.ts"), "utf8");
  assert.match(mcp, /human_only: z\s*\.boolean\(\)/);
  assert.match(mcp, /humanOnly: human_only/);
  assert.ok(mcp.includes("human_only: true を付ける(#1336。質問の頭に【本人だけ】と書かない"));
  for (const f of ["components/QuestionBell.tsx", "components/TaskDetail.tsx", "components/AiView.tsx"]) {
    const src = fs.readFileSync(path.join(process.cwd(), f), "utf8");
    assert.match(src, /<HumanOnlyLine on=\{/, `${f} に本人だけの印`);
  }
});

// ---- クローンの答えの「違う」 ----

test("違う: クローンの答えに印を付け、その種類を任せるのをやめ、タスクに人間のコメント(聞き直してほしい)を書く。2回目は断る", async () => {
  reset();
  const a = ask("一覧の並びはどちらにしますか", ["新しい順", "古い順"]);
  const o = proposeDrafts([{ target: "question", id: a.q.id, option: 1, reason: "前に同じ形で決めた" }], draftTargets(), null);
  setKind(BIZ_Q, "enable");
  assert.deepEqual(answerEnabled(o.added, null), { answered: 1, held: 0 });
  const ans = listCloneAnswers()[0];
  assert.equal(ans.wrongAt, null);
  await withToken(async () => {
    assert.equal((await answerWrongPost(req(`/api/clone/answers/${ans.id}`, { method: "POST", body: { action: "wrong" }, ai: true }), params(ans.id))).status, 403);
    assert.equal(kindEnabled(BIZ_Q), true, "AI の鍵では変わらない");
    assert.equal((await answerWrongPost(req(`/api/clone/answers/${ans.id}`, { method: "POST", body: { action: "other" } }), params(ans.id))).status, 400);
    const r = await answerWrongPost(req(`/api/clone/answers/${ans.id}`, { method: "POST", body: { action: "wrong" } }), params(ans.id));
    assert.equal(r.status, 200);
    const body = (await r.json()) as { answer: { wrongAt: string | null }; state: { kinds: { key: string; enabled: boolean }[] } };
    assert.ok(body.answer.wrongAt);
    assert.equal(body.state.kinds.find((k) => k.key === BIZ_Q)!.enabled, false);
    assert.equal((await answerWrongPost(req(`/api/clone/answers/${ans.id}`, { method: "POST", body: { action: "wrong" } }), params(ans.id))).status, 400, "2回目は断る");
  });
  assert.equal(kindEnabled(BIZ_Q), false, "その種類を任せるのをやめる");
  throwsWith(() => markCloneAnswerWrong(ans.id), /もう「違う」を伝えてあります/);
  throwsWith(() => markCloneAnswerWrong(999999), /見つかりませんでした/);
  const c = getDb().get<{ actor: string; detail: string }>(sql`SELECT actor, detail FROM activity_log WHERE task_id = ${a.task.id} AND action = 'comment' ORDER BY id DESC LIMIT 1`)!;
  assert.equal(c.actor, "human");
  const said = (JSON.parse(c.detail) as { text: string }).text;
  assert.ok(said.includes(`質問 q${a.q.id}「一覧の並びはどちらにしますか」に、クローンが「新しい順」と答えましたが、違います。`), said);
  assert.ok(said.includes("もう一度 ask_human で私に聞いてください"), said);
  assert.equal(humanAwaitsReply(a.task.id), true, "AI の返事を待つコメントになる");
  // 聞いた AI がクローンの答えをまだ受け取っていなければ、答えと一緒に、続きのコメント(followUp)として届く
  const answered = sessionView(`ai:${BIZ}`).buckets.answered.find((v) => v.id === a.task.id);
  assert.match(String((answered?.detail as { followUp?: string } | undefined)?.followUp ?? ""), /もう一度 ask_human で私に聞いてください/);
  assert.ok(listCloneAnswers()[0].wrongAt);
  // 受け取った後なら、返事を待つコメント(needsResponse)として届く
  setKind(BIZ_Q, "enable");
  const b = ask("見出しの色はどちらにしますか", ["青", "赤"]);
  const o2 = proposeDrafts([{ target: "question", id: b.q.id, option: 1, reason: "前に同じ形で決めた" }], draftTargets(), null);
  answerEnabled(o2.added, null);
  addComment(b.task.id, "クローンの答えを受け取りました。青で進めます", `ai:${BIZ}`);
  markCloneAnswerWrong(listCloneAnswers().find((x) => x.taskId === b.task.id)!.id);
  assert.ok(
    sessionView(`ai:${BIZ}`).buckets.needsResponse.some((v) => v.id === b.task.id),
    "聞いた AI は needsResponse で読む"
  );
  assert.equal(getCloneAnswer(999999), null);
});

test("違う: タスクが消えていてコメントを書けない時は断り、印も種類も変えない(揃って残すか、どれも残さない)", () => {
  reset();
  const a = ask("見出しの色はどちらにしますか", ["青", "赤"]);
  const o = proposeDrafts([{ target: "question", id: a.q.id, option: 1, reason: "前に同じ形で決めた" }], draftTargets(), null);
  setKind(BIZ_Q, "enable");
  answerEnabled(o.added, null);
  const ans = listCloneAnswers().find((x) => x.taskId === a.task.id)!;
  deleteTask(a.task.id, "human");
  throwsWith(() => markCloneAnswerWrong(ans.id), /タスクが見つからないため、AI に聞き直しを頼めませんでした/);
  assert.equal(getCloneAnswer(ans.id)!.wrongAt, null, "印を付けない");
  assert.equal(kindEnabled(BIZ_Q), true, "任せるのをやめない");
});

// ---- 画面の部品 ----

test("画面: 受付の窓に秘書長からの質問・判断の札・覚える札。受付を開くボタンに数。クローンの画面に「質問を作る」と「違う」", () => {
  const src = (f: string) => fs.readFileSync(path.join(process.cwd(), f), "utf8");
  const panel = src("components/ChatPanel.tsx");
  for (const s of ["秘書長からの質問(", "今は答えない", "秘書長の判断", "そのとおり", "本当はどうしますか", "覚える札", "setChiefAskCount("]) assert.ok(panel.includes(s), s);
  assert.ok(panel.includes("!e.nativeEvent.isComposing && !busy && text.trim()"), "送っている間は、Enter でも送らない");
  for (const f of ["components/ChatDock.tsx", "components/AiView.tsx", "components/TodayRail.tsx"]) assert.match(src(f), /<ChiefAskCount \/>/, f);
  assert.match(src("components/Sidebar.tsx"), /useChiefAskCount\(\)/);
  const clone = src("components/CloneView.tsx");
  for (const s of ["質問を作る", "clone-wrong", "あなたの言葉", "/api/clone/answers/"]) assert.ok(clone.includes(s), s);
});

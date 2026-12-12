/**
 * #1371: 受付・秘書長・クローンを、1人の「秘書」にまとめる。人間は「1つの人格に統合して名前をつけて」
 * 「質問は納得するまで1日に何個でもいい」「成長してるって実感できるようにして」と書き、名前は「秘書でいいや」と選んだ。
 * 確かめる事: 呼び名の設定(画面と決まり文)・続けて聞く質問と「今日はここまで」・育ちの記録の数え方と窓の1行・
 * 窓と窓の外の知り合わせ(窓の外でした事の数・窓で決めた事だけ)。
 * Claude API は偽のモデル(窓は setChatModelForTest、窓の外は setCloneModelForTest)で受ける。本物には送らない
 */
import "./setup";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { createTask, ValidationError } from "../lib/tasks";
import { recordCloneAnswer } from "../lib/aiChangeLog";
import { listAiChanges } from "../lib/aiChanges";
import { CHAT_SYSTEM, chatSystem } from "../lib/chat/prompt";
import { promptHash, PROMPT_HASH, requestParams, runChatTurn, setChatModelForTest, type ChatEvent, type ModelCall, type ModelReply } from "../lib/chat/turn";
import { chatView, closeConversation, conversationForTurn, type ChatItem } from "../lib/chat/store";
import { actorInfo } from "../components/types";
import { chatState } from "../lib/chat/state";
import {
  BACKUP_KEEP_SETTINGS,
  checkSecretaryName,
  chatSetting,
  scrubChatSecrets,
  SECRETARY_DEFAULT,
  SECRETARY_NAME_MAX,
  secretaryName,
  setChatKey,
  setSecretaryName,
} from "../lib/chat/settings";
import { tokyoDay } from "../lib/chat/time";
import {
  addHumanNote,
  actOnNote,
  actOnWant,
  finishRun,
  claimRun,
  getRun,
  lastActiveRun,
  listRuns,
  proposeNotes,
  proposeWants,
} from "../lib/clone/store";
import {
  answerAsk,
  asksFullReason,
  asksRoom,
  asksStoppedToday,
  ASKS_OPEN_MAX,
  dismissAsk,
  listOpenAsks,
  openAskCount,
  proposeAsks,
  resumeAsks,
  stopAsksToday,
  visibleOpenAskCount,
  visibleOpenAsks,
} from "../lib/clone/asks";
import {
  asksBox,
  asksChainDue,
  asksContinue,
  asksContext,
  asksDue,
  chainInFlight,
  cleanLearned,
  draftsContext,
  kickAsksChain,
  reviewContext,
  reviewStats,
  setCloneModelForTest,
  skipReason,
  startButtonRun,
  wantsContext,
} from "../lib/clone/run";
import { cloneAsksSystem, cloneDraftsSystem, cloneProposeSystem, cloneReviewSystem, cloneWantsSystem, CLONE_ASKS_SYSTEM, LEARNED_LINE_MAX, LEARNED_MAX } from "../lib/clone/prompt";
import { PROPOSE_ASKS, PROPOSE_WANTS } from "../lib/clone/tools";
import {
  agreeParts,
  agreeRate,
  entrustedAt,
  growthCandidates,
  growthWeek,
  growthWeeks,
  GROWTH_KIND_FRESH_MS,
  GROWTH_MIN_JUDGED,
  GROWTH_WEEKS,
  kindLabel,
  learnedOf,
  pointDiff,
  postGrowthLines,
  rulesLearned,
  weekLabel,
  weekStart,
} from "../lib/clone/growth";
import { backgroundDigest, chatDecisions, decisionsSection, DECISION_DAYS, DECISIONS_READ, DIGEST_DEFAULT_MS, DIGEST_MAX_MS, DIGEST_REFS, digestFrom, lastTalkAt } from "../lib/clone/digest";
import { cloneState } from "../lib/clone/state";
import { recordUsage } from "../lib/chat/cost";
import { nudgeComment } from "../lib/chief/nudge";
import { proposeContext, type ProposeTarget } from "../lib/chief/propose";
import { GET as chatGet } from "../app/api/chat/route";
import { GET as nameGet, POST as namePost } from "../app/api/chat/name/route";
import { POST as askPost } from "../app/api/clone/asks/[id]/route";
import { POST as stopPost } from "../app/api/clone/asks/stop/route";
import { GET as countGet } from "../app/api/clone/asks/count/route";
import { GET as asksGet } from "../app/api/clone/asks/route";
import { POST as kindsPost } from "../app/api/clone/kinds/route";
import { POST as chiefKindsPost } from "../app/api/chief/kinds/route";

const BIZ = "claude-code:haruki";
const USAGE = { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
const reply = (content: unknown[], stop = "tool_use"): ModelReply => ({ content, stop_reason: stop, model: "claude-opus-5-5", usage: USAGE });
const text = (t: string) => ({ type: "text", text: t, citations: null });
const use = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input });
const throwsWith = (fn: () => unknown, re: RegExp) => assert.throws(fn, (e: unknown) => e instanceof ValidationError && re.test(e.message));

type Sent = { system: { text: string }[]; tools: { name: string }[]; messages: { role: string; content: { type: string; text?: string }[] }[] };
function fake(handler: (p: Sent, i: number) => ModelReply | Promise<ModelReply>): { call: ModelCall; sent: Sent[] } {
  const sent: Sent[] = [];
  const call: ModelCall = async (params, on) => {
    const p = JSON.parse(JSON.stringify(params)) as Sent;
    sent.push(p);
    const r = await handler(p, sent.length - 1);
    for (const b of r.content) if ((b as { type: string }).type === "text") on.text((b as { text: string }).text);
    return r;
  };
  return { call, sent };
}
const firstText = (p: Sent) => p.messages[0].content[0].text ?? "";
const lastUserText = (p: Sent) => p.messages.filter((m) => m.role === "user").at(-1)!.content[0].text ?? "";

function reset() {
  const db = getDb();
  for (const t of [
    "chat_messages",
    "chat_proposals",
    "chat_conversations",
    "chat_usage",
    "chat_settings",
    "clone_wants",
    "clone_notes",
    "clone_runs",
    "clone_drafts",
    "clone_kinds",
    "clone_answers",
    "clone_asks",
    "clone_growth_lines",
    "chief_nudges",
    "chief_bottlenecks",
  ])
    db.run(sql.raw(`DELETE FROM ${t}`));
  db.run(sql`UPDATE tasks SET status = 'archived' WHERE status <> 'archived'`);
  setChatModelForTest(null);
  setCloneModelForTest(null);
}

const req = (url: string, init: { method?: string; body?: unknown; ai?: boolean } = {}) =>
  new NextRequest(`http://localhost${url}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", ...(init.ai ? { authorization: "Bearer sk-1371", "x-actor-id": "claude-code:c1371" } : {}) },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
const params = (id: number) => ({ params: Promise.resolve({ id: String(id) }) });
const withToken = async (fn: () => Promise<void>) => {
  process.env.API_TOKEN = "sk-1371";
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
/** テストの中でも、続けて聞く回を動かす(毎時の確かめの evenInTests と同じ) */
const ON = { evenInTests: true };
/** テストの中の印(NODE_TEST_CONTEXT)を外して動かす。口(route)から続けて聞く回を始める時に使う */
async function outsideTests<T>(fn: () => Promise<T>): Promise<T> {
  const prev = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  try {
    return await fn();
  } finally {
    if (prev !== undefined) process.env.NODE_TEST_CONTEXT = prev;
  }
}
const q = (t: string, options: string[] = []) => ({ text: t, options, why: "やりたい事「家族と出かける日を増やす」で迷った" });
/** 材料(決めたやりたい事)を1つ置く */
function decideWant(t = "家族と出かける日を増やす") {
  const w = proposeWants([{ text: t, reason: "#12", weight: "high" }], null);
  actOnWant(w.added[0].id, { action: "decide" });
}
/** 質問の回を1回(ボタン)。items と satisfied を偽のモデルが返す */
async function asksRun(input: Record<string, unknown>, now = new Date()) {
  const f = fake(() => reply([use("a", "propose_asks", input)]));
  setCloneModelForTest(f.call);
  const { run, done } = startButtonRun(now, "asks");
  const out = run.status === "running" ? await done : run;
  setCloneModelForTest(null);
  return { run: out, sent: f.sent };
}
const conv = () => getDb().get<{ id: number }>(sql`INSERT INTO chat_conversations (started_at, last_at) VALUES (${new Date().toISOString()}, ${new Date().toISOString()}) RETURNING id`)!.id;
/** 判断・振り分け・順番の札を、答えた形で1枚置く */
function cardRow(kind: "judgment" | "route" | "order", changes: Record<string, unknown>, appliedAt: string | null, title = "決める事", description = "選ぶ物", convId = conv()) {
  return getDb().get<{ id: number }>(sql`INSERT INTO chat_proposals (conversation_id, message_id, title, description, assignee, kind, changes, created_at, applied_at)
    VALUES (${convId}, 1, ${title}, ${description}, 'human', ${kind}, ${JSON.stringify(changes)}, ${appliedAt ?? new Date().toISOString()}, ${appliedAt}) RETURNING id`)!.id;
}
let taskN = 0;
const task = () => createTask({ title: `HS1371 ${++taskN}`, status: "todo", assigneeType: "ai", assigneeId: BIZ }, "human");
function draftRow(status: string, resolvedAt: string | null, createdAt = new Date().toISOString(), kind: "question" | "report" = "question") {
  const t = task();
  return getDb().get<{ id: number }>(sql`INSERT INTO clone_drafts (target_kind, target_id, task_id, ai, draft, reason, status, human_choice, created_at, resolved_at)
    VALUES (${kind}, ${String(Math.random())}, ${t.id}, ${`ai:${BIZ}`}, '{"answer":"A"}', '#1', ${status}, 'B', ${createdAt}, ${resolvedAt}) RETURNING id`)!.id;
}
function answerRow(at: string, wrongAt: string | null = null, option = "A する") {
  const t = task();
  getDb().run(sql`INSERT INTO clone_answers (question_id, task_id, kind, option, reason, at, wrong_at) VALUES (1, ${t.id}, 'k', ${option}, '#1', ${at}, ${wrongAt})`);
  return t;
}

// ---- 呼び名 ----

test("呼び名: 既定は「秘書」。1行・12字まで・【】「」は断る。前後の空白を除き、「秘書」に戻すと入れた値を消す", () => {
  reset();
  assert.equal(SECRETARY_DEFAULT, "秘書");
  assert.equal(SECRETARY_NAME_MAX, 12);
  assert.equal(secretaryName(), "秘書");
  throwsWith(() => checkSecretaryName(""), /書いてください/);
  throwsWith(() => checkSecretaryName("   "), /書いてください/);
  throwsWith(() => checkSecretaryName(3), /書いてください/);
  throwsWith(() => checkSecretaryName("さく\nら"), /1行/);
  throwsWith(() => checkSecretaryName("あ".repeat(13)), /12字まで/);
  assert.equal(checkSecretaryName("あ".repeat(12)), "あ".repeat(12));
  assert.equal(checkSecretaryName("😀".repeat(12)), "😀".repeat(12), "絵文字も1字に数える");
  throwsWith(() => checkSecretaryName("【秘書】"), /【】と「」/);
  throwsWith(() => checkSecretaryName("「秘書」"), /【】と「」/);
  assert.equal(setSecretaryName("  さくら "), "さくら");
  assert.equal(secretaryName(), "さくら");
  assert.equal(chatSetting("secretary_name"), "さくら");
  assert.equal(setSecretaryName("ＡＩ秘書"), "AI秘書", "全角の英字は半角にそろえる");
  assert.equal(setSecretaryName("秘書"), "秘書");
  assert.equal(chatSetting("secretary_name"), null, "「秘書」に戻すと消す");
});

test("呼び名: 決まり文に入る(窓と窓の外の5つの回)。変えると印が変わり、次の話しかけで新しい話になる", async () => {
  reset();
  assert.equal(CHAT_SYSTEM, chatSystem("秘書"));
  const s = chatSystem("さくら");
  assert.ok(s.includes("持ち主の人間1人の秘書です。人間はあなたを「さくら」と呼びます"), s.slice(0, 120));
  assert.ok(s.includes("札には「さくらが決めた」の印が付く"));
  assert.ok(!s.includes("受付です") && !s.includes("秘書長"), "前の名前は書かない");
  for (const s2 of ["# 窓の外でした事", "人間は「今日はここまで」で止められる", "あなたは、反映の許可・送る・払う・予約・消す・片付けをしない"]) assert.ok(s.includes(s2), s2);
  for (const f of [cloneWantsSystem, cloneReviewSystem, cloneDraftsSystem, cloneAsksSystem, cloneProposeSystem]) {
    const t = f("さくら");
    assert.ok(t.startsWith("あなたは、TODO アプリ「my-todo」の、持ち主の人間1人の秘書です。人間はあなたを「さくら」と呼びます。"), t.slice(0, 80));
    assert.ok(t.includes("窓(アプリの画面のチャット)で人間と話すのも、窓の外で動くのも、あなたです"));
    assert.ok(!/クローン|秘書長|受付/.test(t), "前の名前は書かない");
    assert.ok(!/haruki|ハルキ/i.test(t));
  }
  assert.notEqual(promptHash(chatSystem("さくら")), PROMPT_HASH);
  assert.equal(promptHash(CHAT_SYSTEM), PROMPT_HASH);
  assert.equal((requestParams([], s).system as { text: string }[])[0].text, s);
  // 窓: 呼び名を入れた決まり文を送る。変えると、新しい話にして知らせる
  const f = fake(() => reply([text("はい。")], "end_turn"));
  setChatModelForTest(f.call);
  await turn("こんにちは");
  assert.equal(f.sent[0].system[0].text, CHAT_SYSTEM);
  const first = chatView().conversation!.id;
  setSecretaryName("さくら");
  const ev = await turn("名前を変えたよ");
  assert.equal(f.sent[1].system[0].text, chatSystem("さくら"));
  assert.notEqual(chatView().conversation!.id, first, "決まり文が変わったので新しい話");
  assert.ok(ev.some((e) => e.type === "notice" && e.text === "さくらの決まりと道具が変わったので、新しい話にしました"));
  await turn("続き");
  assert.equal(f.sent[2].messages.length, 3, "同じ名前の間は同じ話");
  setChatModelForTest(null);
  // 窓の外: 質問の回も、呼び名を入れた決まり文
  decideWant();
  const r = await asksRun({ items: [], satisfied: true });
  assert.equal(r.sent[0].system[0].text, cloneAsksSystem("さくら"));
  setSecretaryName("秘書");
});

test("呼び名の口: 人間だけ(AI の鍵は 403)。形が違えば 400。窓・秘書の画面・数の口が、呼び名を返す", async () => {
  reset();
  await withToken(async () => {
    assert.equal((await nameGet(req("/api/chat/name", { ai: true }))).status, 403);
    assert.equal((await namePost(req("/api/chat/name", { method: "POST", body: { name: "さくら" }, ai: true }))).status, 403);
    assert.equal(secretaryName(), "秘書", "AI の鍵では変わらない");
    assert.deepEqual(await (await nameGet(req("/api/chat/name"))).json(), { name: "秘書" });
    const bad = await namePost(req("/api/chat/name", { method: "POST", body: { name: "あ".repeat(13) } }));
    assert.equal(bad.status, 400);
    assert.equal((await namePost(req("/api/chat/name", { method: "POST" }))).status, 400);
    const ok = await namePost(req("/api/chat/name", { method: "POST", body: { name: "さくら" } }));
    assert.deepEqual([ok.status, await ok.json()], [200, { name: "さくら" }]);
    assert.equal(chatState().name, "さくら");
    assert.equal(cloneState().name, "さくら");
    assert.equal(cloneState().nameMax, 12);
    assert.deepEqual(await (await countGet(req("/api/clone/asks/count"))).json(), { open: 0, name: "さくら" });
    setSecretaryName("秘書");
  });
});

// ---- 続けて聞く・今日はここまで ----

test("質問: 1日の数は決めない。答えていない物は3つまで。秘書が「まだ」と言えば、答え終えた時に次の回を続ける", async () => {
  reset();
  decideWant();
  assert.equal(ASKS_OPEN_MAX, 3);
  const t0 = new Date("2026-12-11T01:00:00Z");
  const r1 = await asksRun({ items: [q("一つ目"), q("二つ目")], satisfied: false }, t0);
  assert.equal(r1.run.status, "ok");
  assert.equal(r1.run.satisfied, false, "まだ確かめたい");
  assert.equal(r1.run.summary, "質問を2件作りました。答え終えたら、続けて聞きます。読む道具を0回使いました。");
  assert.match(firstText(r1.sent[0]), /今回作ってよい数: 3件\(答えていない質問と合わせて3つまで。答えていない質問は今 0件。今日作った質問は 0件\)/);
  assert.equal(asksChainDue(t0), false, "答えていない物がある間は続けない");
  const [a1, a2] = listOpenAsks();
  answerAsk(a1.id, "仕事");
  assert.equal(asksChainDue(t0), false, "まだ1つ残っている");
  answerAsk(a2.id, "週末");
  assert.equal(asksChainDue(t0), true, "答え終えた");
  // 続ける回: 毎時の確かめでもボタンでもなく、続けて動く(trigger = chain)。1日の数は数えない
  const f = fake(() => reply([use("a", "propose_asks", { items: [q("三つ目")], satisfied: true })]));
  setCloneModelForTest(f.call);
  // テストの中と CLONE_AUTO=off の時は、自分からは動かない(毎時の確かめと同じ)
  assert.equal(kickAsksChain(t0), false, "テストの中");
  process.env.CLONE_AUTO = "off";
  try {
    assert.equal(await outsideTests(async () => kickAsksChain(t0)), false, "CLONE_AUTO=off");
  } finally {
    delete process.env.CLONE_AUTO;
  }
  assert.equal(listRuns(1)[0].trigger, "button", "動いていない");
  assert.equal(kickAsksChain(t0, ON), true);
  assert.equal(kickAsksChain(t0, ON), false, "動いている間は2つ目を始めない");
  await chainInFlight();
  setCloneModelForTest(null);
  const run = listRuns(1)[0];
  assert.deepEqual([run.kind, run.trigger, run.status, run.satisfied], ["asks", "chain", "ok", true]);
  assert.match(firstText(f.sent[0]), /人間が前の質問に答え終えたので、続けて動いた質問の回です。/);
  assert.match(firstText(f.sent[0]), /今日作った質問は 2件/);
  assert.equal(openAskCount(), 1);
  // 「今はこれで十分」なら、答え終えても続けない
  answerAsk(listOpenAsks()[0].id, "はい");
  assert.equal(asksChainDue(t0), false);
  assert.equal(kickAsksChain(t0, ON), false);
  // 同じ日でも、閉じれば3つまで作れる
  assert.equal(asksRoom(t0), 3);
  assert.equal(asksFullReason(t0), null);
  // 秘書の画面の「この24時間に作った」は、数えるだけ(止めには使わない)。13時間前に作った物も数える
  assert.equal(cloneState(new Date(t0.getTime() + 13 * 3_600_000)).asks!.made24h, 3);
  assert.equal(cloneState(new Date(t0.getTime() + 25 * 3_600_000)).asks!.made24h, 0);
});

test("質問: 「まだ」でも、出した質問が0件なら続けない。書いていない(満足の印が無い)時も続けない", async () => {
  reset();
  decideWant();
  const t0 = new Date("2026-12-11T01:00:00Z");
  const r = await asksRun({ items: [q("あ".repeat(201))], satisfied: false }, t0);
  assert.equal(r.run.satisfied, true, "形の違う質問だけで、0件だった");
  assert.equal(asksChainDue(t0), false);
  const r2 = await asksRun({ items: [q("印の無い回")] }, new Date(t0.getTime() + 60_000));
  assert.equal(r2.run.satisfied, true, "satisfied を書いていない");
  dismissAsk(listOpenAsks()[0].id);
  assert.equal(asksChainDue(t0), false);
  // 失敗した回の後も続けない
  const run = claimRun("asks", "button", new Date(t0.getTime() + 120_000))!;
  finishRun(run.id, { status: "failed", error: "x" });
  assert.equal(asksChainDue(t0), false);
  // #1371 より前の回(満足の印が無い)の後も続けない
  const old = claimRun("asks", "button", new Date(t0.getTime() + 180_000))!;
  finishRun(old.id, { status: "ok", summary: "前の回" });
  assert.equal(getRun(old.id)!.satisfied, null);
  assert.equal(asksChainDue(t0), false);
  // 動いている回の間も続けない
  claimRun("asks", "button", new Date(t0.getTime() + 240_000));
  assert.equal(asksChainDue(t0), false);
  getDb().run(sql`UPDATE clone_runs SET status = 'failed' WHERE status = 'running'`);
  // 道具の形: satisfied と learned は、必ず書く欄
  assert.deepEqual(PROPOSE_ASKS.input_schema.required, ["items", "satisfied"]);
  assert.equal((PROPOSE_ASKS.input_schema.properties as Record<string, { type: string }>).satisfied.type, "boolean");
  assert.deepEqual(PROPOSE_WANTS.input_schema.required, ["items", "learned"]);
  for (const s of ["1日の数は決めていない", "satisfied が false なら、次の質問の回がすぐ動く", "今はこれで十分なら satisfied を true にする", "人間は「今日はここまで」で止められる"])
    assert.ok(CLONE_ASKS_SYSTEM.includes(s), s);
});

test("質問の口: 答えると続けて聞く回を始め、thinking を返す。考えている間は、窓の欄に「考えています」", async () => {
  reset();
  decideWant();
  await asksRun({ items: [q("一つ目", ["はい", "いいえ"])], satisfied: false });
  const a = listOpenAsks()[0];
  let release!: () => void;
  const gate = new Promise<void>((ok) => (release = ok));
  setCloneModelForTest(
    fake(async () => {
      await gate;
      return reply([use("a", "propose_asks", { items: [q("次の質問")], satisfied: true })]);
    }).call
  );
  await withToken(async () => {
    const res = await outsideTests(() => askPost(req(`/api/clone/asks/${a.id}`, { method: "POST", body: { action: "answer", answer: "はい" } }), params(a.id)));
    const body = (await res.json()) as { count: number; thinking: boolean };
    assert.deepEqual([res.status, body.count, body.thinking], [200, 0, true]);
    const box = asksBox();
    assert.deepEqual([box.thinking, box.asks.length, box.done], [true, 0, false]);
    assert.equal(chatState().chief.box.thinking, true);
    release();
    await chainInFlight();
    const after = asksBox();
    assert.deepEqual([after.thinking, after.asks.map((x) => x.text)], [false, ["次の質問"]]);
    // 「今は答えない」は続けない(thinking は false)
    const dis = await askPost(req(`/api/clone/asks/${after.asks[0].id}`, { method: "POST", body: { action: "dismiss" } }), params(after.asks[0].id));
    assert.equal(((await dis.json()) as { thinking: boolean }).thinking, false);
  });
  setCloneModelForTest(null);
});

test("今日はここまで: 日本時間の次の日まで、質問を作らず窓に出さない。やっぱり続けるで戻る。口は人間だけ", async () => {
  reset();
  decideWant();
  const t0 = new Date("2026-12-11T14:00:00Z"); // 日本時間の12/11 23:00
  proposeAsks([q("出ている質問")], [], null, t0);
  assert.equal(tokyoDay(t0), "2026-12-11");
  stopAsksToday(t0);
  assert.equal(asksStoppedToday(t0), true);
  assert.equal(asksRoom(t0), 0);
  assert.match(asksFullReason(t0) ?? "", /「今日はここまで」にしています。明日\(日本時間の0時から\)、また聞きます/);
  assert.deepEqual([visibleOpenAsks(t0).length, visibleOpenAskCount(t0), openAskCount()], [0, 0, 1], "答えていない物は明日また出す");
  dismissAsk(listOpenAsks()[0].id);
  assert.equal(asksDue(t0), false, "毎時の回も動かない");
  // 秘書が「まだ」と言った回があっても、続けない
  const unsat = claimRun("asks", "button", new Date(t0.getTime() - 60_000))!;
  finishRun(unsat.id, { status: "ok", summary: "x", satisfied: false }, new Date(t0.getTime() - 60_000));
  assert.equal(asksChainDue(t0), false, "続ける回も動かない");
  assert.equal(asksContinue(t0), false);
  assert.equal(cloneState(t0).asks!.chain, false, "秘書の画面にも「続けて聞きます」を出さない");
  assert.equal(asksChainDue(new Date("2026-12-11T15:30:00Z")), true, "次の日は続ける");
  assert.equal(cloneState(new Date("2026-12-11T15:30:00Z")).asks!.chain, true);
  getDb().run(sql`DELETE FROM clone_runs`);
  const b = asksBox(t0);
  assert.deepEqual([b.stoppedToday, b.thinking, b.done, b.stop], [true, false, false, null]);
  // ボタンも、Claude API を呼ばずに止めた記録を残す
  const r = await asksRun({ items: [q("作らない")], satisfied: true }, t0);
  assert.equal(r.run.status, "skipped");
  assert.equal(r.sent.length, 0);
  // 日本時間の次の日(12/12 00:30)には戻る
  const next = new Date("2026-12-11T15:30:00Z");
  assert.equal(asksStoppedToday(next), false);
  assert.equal(asksRoom(next), 3);
  assert.equal(asksDue(next), true);
  // やっぱり続ける
  stopAsksToday(t0);
  resumeAsks();
  assert.equal(asksStoppedToday(t0), false);
  await withToken(async () => {
    assert.equal((await stopPost(req("/api/clone/asks/stop", { method: "POST", body: { stop: true }, ai: true }))).status, 403);
    assert.equal(asksStoppedToday(), false);
    assert.equal((await stopPost(req("/api/clone/asks/stop", { method: "POST", body: { stop: "true" } }))).status, 400);
    const on = await stopPost(req("/api/clone/asks/stop", { method: "POST", body: { stop: true } }));
    assert.deepEqual([on.status, ((await on.json()) as { stoppedToday: boolean }).stoppedToday], [200, true]);
    assert.equal(cloneState().asks!.stoppedToday, true);
    assert.equal(chatState().chief.box.stoppedToday, true);
    const off = await stopPost(req("/api/clone/asks/stop", { method: "POST", body: { stop: false } }));
    assert.equal(((await off.json()) as { stoppedToday: boolean }).stoppedToday, false);
  });
});

test("毎時の質問の回: その日の初めに1回。動いた後でも、その回より新しい違いがあれば、同じ日にもう1回", async () => {
  reset();
  decideWant();
  const t0 = new Date("2026-12-11T01:00:00Z");
  assert.equal(asksDue(t0), true);
  await asksRun({ items: [], satisfied: true }, t0);
  const later = new Date(t0.getTime() + 3 * 3_600_000);
  assert.equal(asksDue(later), false, "今日はもう動いた");
  // 秘書が「まだ」と言った回の後は、同じ日でも動く(「今は答えない」の後や、続ける回を始められなかった時を拾う)
  getDb().run(sql`UPDATE clone_runs SET satisfied = 0 WHERE kind = 'asks'`);
  assert.equal(asksDue(later), true);
  getDb().run(sql`UPDATE clone_runs SET satisfied = 1 WHERE kind = 'asks'`);
  assert.equal(asksDue(later), false);
  // 新しい違い(下書きと違う答え)が出来れば、また動く
  draftRow("other", new Date(t0.getTime() + 3_600_000).toISOString());
  assert.equal(asksDue(later), true);
  // 失敗した後の6時間は動かない(日が替わっても)。日本時間の12/11 23:00 に失敗 → 12/12 03:00 は動かない、06:00 は動く
  const failAt = new Date("2026-12-11T14:00:00Z");
  const run = claimRun("asks", "hourly", failAt)!;
  finishRun(run.id, { status: "failed", error: "x" }, failAt);
  assert.equal(lastActiveRun("asks")!.status, "failed");
  assert.equal(asksDue(new Date(failAt.getTime() + 4 * 3_600_000)), false, "6時間の内");
  assert.equal(asksDue(new Date(failAt.getTime() + 7 * 3_600_000)), true, "6時間たった");
});

test("費用の上限で質問を止めている時: 続ける回は動かさず、止めた記録は24時間に1つ。窓の欄に訳を出す", async () => {
  reset();
  decideWant();
  const t0 = new Date();
  await asksRun({ items: [q("一つ目")], satisfied: false }, t0);
  answerAsk(listOpenAsks()[0].id, "はい");
  recordUsage({ at: t0.toISOString(), conversationId: null, model: "claude-opus-5-5", tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, usd: 49, source: "clone" });
  setCloneModelForTest(fake(() => reply([use("a", "propose_asks", { items: [q("動かない")], satisfied: true })])).call);
  assert.match(skipReason(t0) ?? "", /上限/);
  assert.equal(kickAsksChain(t0, ON), false);
  const skip = listRuns(1)[0];
  assert.deepEqual([skip.kind, skip.trigger, skip.status], ["asks", "chain", "skipped"]);
  kickAsksChain(new Date(t0.getTime() + 3_600_000), ON);
  assert.equal(listRuns(5).filter((r) => r.status === "skipped").length, 1, "24時間の内は、止めた記録を足さない");
  kickAsksChain(new Date(t0.getTime() + 25 * 3_600_000), ON);
  assert.equal(listRuns(5).filter((r) => r.status === "skipped").length, 2);
  assert.match(asksBox(t0).stop ?? "", /上限/);
  getDb().run(sql`DELETE FROM chat_usage`);
  assert.equal(asksBox(t0).stop, null);
  setCloneModelForTest(null);
});

test("今はこれで十分: その日に、秘書が満足して答えていない物が無い時だけ、窓の欄に出す", async () => {
  reset();
  decideWant();
  const t0 = new Date("2026-12-11T01:00:00Z");
  assert.equal(asksBox(t0).done, false, "まだ回が無い");
  await asksRun({ items: [q("一つ目")], satisfied: true }, t0);
  assert.equal(asksBox(t0).done, false, "答えていない物がある");
  answerAsk(listOpenAsks()[0].id, "はい", t0);
  assert.equal(asksBox(t0).done, true);
  assert.equal(asksBox(new Date("2026-12-11T16:00:00Z")).done, false, "日本時間の次の日は出さない");
  stopAsksToday(t0);
  assert.equal(asksBox(t0).done, false, "今日はここまでの時は出さない");
  resumeAsks();
  getDb().run(sql`UPDATE clone_runs SET satisfied = 0`);
  assert.equal(asksBox(t0).done, false, "まだ聞きたい時は出さない");
});

// ---- 育ちの記録 ----

test("育ちの週: 日本時間の月曜0時から。名前は「12/7〜12/13」", () => {
  assert.equal(weekStart(new Date("2026-12-13T14:59:00Z")).toISOString(), "2026-12-06T15:00:00.000Z", "日曜 23:59 は前の月曜から");
  assert.equal(weekStart(new Date("2026-12-13T15:00:00Z")).toISOString(), "2026-12-13T15:00:00.000Z", "月曜 0:00 から新しい週");
  assert.equal(weekStart(new Date("2026-12-09T03:00:00Z")).toISOString(), "2026-12-06T15:00:00.000Z");
  assert.equal(weekLabel(new Date("2026-12-06T15:00:00Z")), "12/7〜12/13");
  assert.equal(weekLabel(new Date("2026-12-27T15:00:00Z")), "12/28〜1/3");
  assert.equal(pointDiff(0.7, 0.62), 8);
  assert.equal(pointDiff(0.5, 0.5), 0);
  assert.equal(pointDiff(0.4, 0.5), -10);
  assert.equal(pointDiff(null, 0.5), null);
  assert.equal(pointDiff(0.5, null), null);
});

test("合った割合: 判断の札・下書き・振り分けと順番の札・任された答え。人間が答えていない物と、閉じた物は数えない", () => {
  reset();
  const from = "2026-12-06T15:00:00.000Z";
  const to = "2026-12-13T15:00:00.000Z";
  const inW = "2026-12-09T03:00:00.000Z";
  const outW = "2026-12-14T03:00:00.000Z";
  cardRow("judgment", { why: "", verdict: "agreed" }, inW);
  cardRow("judgment", { why: "", verdict: "differed" }, inW);
  cardRow("judgment", { why: "" }, inW); // 答えていない
  cardRow("judgment", { why: "", verdict: "agreed" }, outW); // 週の外
  draftRow("used", inW);
  draftRow("edited", inW);
  draftRow("other", inW);
  draftRow("expired", inW);
  draftRow("answered", inW);
  draftRow("pending", null);
  for (const o of ["used", "direct"]) cardRow("route", { seq: 1, to: "business", outcome: o }, inW);
  for (const o of ["edited", "differed", "wrong"]) cardRow("order", { items: [], outcome: o }, inW);
  cardRow("route", { seq: 1, to: "business", stale: "x" }, inW); // 答えていない
  answerRow(inW);
  answerRow(inW, outW);
  answerRow(outW);
  const p = agreeParts(from, to);
  assert.deepEqual(p.judgment, { hit: 1, total: 2 });
  assert.deepEqual(p.drafts, { hit: 1, total: 3 });
  assert.deepEqual(p.cards, { hit: 2, total: 5 });
  assert.deepEqual(p.answers, { hit: 1, total: 2 });
  assert.deepEqual(agreeRate(p), { hit: 5, total: 12, rate: 5 / 12 });
  assert.deepEqual(agreeRate(agreeParts(to, "2026-12-20T15:00:00.000Z")), { hit: 2, total: 2, rate: 1 }, "次の週: 判断1・答え1");
  assert.equal(agreeRate(agreeParts("2026-11-01T00:00:00.000Z", "2026-11-08T00:00:00.000Z")).rate, null, "数が無ければ null");
});

test("覚えた決まり: あなたの言葉と、採った案を分けて数える。外した物・案のままの物は数えない。採った時刻で数える", () => {
  reset();
  const at = new Date("2026-12-09T03:00:00Z");
  addHumanNote("平日の夜は家の用事を先にする", "窓の話", "chat", null, at);
  addHumanNote("土曜は休む → はい", "質問への答え", "answer", null, at);
  const dropped = addHumanNote("消す決まり", "窓の話", "chat", null, at);
  actOnNote(dropped.id, "drop", at);
  const o = proposeNotes([{ text: "1回だけの事は出さない", why: "外された" }, { text: "案のまま", why: "x" }], null, new Date("2026-12-01T00:00:00Z"));
  actOnNote(o.added[0].id, "adopt", at);
  assert.deepEqual(rulesLearned("2026-12-06T15:00:00.000Z", "2026-12-13T15:00:00.000Z"), { human: 2, adopted: 1 });
  assert.deepEqual(rulesLearned("2026-11-29T15:00:00.000Z", "2026-12-06T15:00:00.000Z"), { human: 0, adopted: 0 }, "案を出した週ではなく、採った週");
});

test("任された種類: 週の終わりに任されていた数。やめた種類は、やめた時刻の前の週まで数える", () => {
  reset();
  const db = getDb();
  db.run(sql`INSERT INTO clone_kinds (kind, enabled, enabled_at) VALUES ('ai:a|question', 1, '2026-12-01T00:00:00.000Z')`);
  db.run(sql`INSERT INTO clone_kinds (kind, enabled, enabled_at, disabled_at) VALUES ('chief|route', 0, '2026-12-02T00:00:00.000Z', '2026-12-10T00:00:00.000Z')`);
  db.run(sql`INSERT INTO clone_kinds (kind, enabled, enabled_at) VALUES ('chief|order', 1, '2026-12-12T00:00:00.000Z')`);
  db.run(sql`INSERT INTO clone_kinds (kind, enabled, offered_at) VALUES ('ai:b|question', 0, '2026-12-03T00:00:00.000Z')`);
  assert.equal(entrustedAt("2026-11-30T00:00:00.000Z"), 0);
  assert.equal(entrustedAt("2026-12-06T15:00:00.000Z"), 2);
  assert.equal(entrustedAt("2026-12-11T00:00:00.000Z"), 1);
  assert.equal(entrustedAt("2026-12-13T15:00:00.000Z"), 2);
  assert.equal(kindLabel("chief|route"), "振り分け");
  assert.equal(kindLabel("chief|order"), "順番決め");
  assert.equal(kindLabel(`ai:${BIZ}|question`, { [BIZ]: "事業AI" }), "事業AIの質問");
});

test("今週わかった事: 表を見直す回が書く。1行60字まで・3行まで。お金の額・秘密・同じ行は外す。回は止めない", async () => {
  reset();
  assert.deepEqual([LEARNED_LINE_MAX, LEARNED_MAX], [60, 3]);
  assert.deepEqual(cleanLearned(null), []);
  assert.deepEqual(cleanLearned("平日の夜"), []);
  assert.deepEqual(
    cleanLearned([" 平日の夜は\n家の用事を先にしています ", "あ".repeat(61), "月に3万円使う", "パスワード: abcd1234", "平日の夜は 家の用事を先にしています", 3, "", "朝は短い用事から始めます", "週末は休みます", "4行目は入らない"]),
    ["平日の夜は 家の用事を先にしています", "朝は短い用事から始めます", "週末は休みます"]
  );
  assert.equal(cleanLearned(["あ".repeat(60)]).length, 1);
  const now = new Date("2026-12-09T03:00:00Z");
  const f = fake(() => reply([use("w", "propose_wants", { items: [{ text: "家族と出かける日を増やす", reason: "#12", weight: "high" }], learned: ["週末は家族の予定を先に入れています", "あ".repeat(61)] })]));
  setCloneModelForTest(f.call);
  const { run, done } = startButtonRun(now, "wants");
  const out = run.status === "running" ? await done : run;
  setCloneModelForTest(null);
  assert.equal(out.status, "ok");
  assert.deepEqual(getRun(out.id)!.learned, ["週末は家族の予定を先に入れています"]);
  assert.equal(f.sent[0].system[0].text, cloneWantsSystem("秘書"));
  assert.deepEqual(learnedOf("2026-12-06T15:00:00.000Z", "2026-12-13T15:00:00.000Z"), ["週末は家族の予定を先に入れています"]);
  assert.deepEqual(learnedOf("2026-12-13T15:00:00.000Z", "2026-12-20T15:00:00.000Z"), []);
  // 行が全部外れた時は、何も残さない
  const g = fake(() => reply([use("w", "propose_wants", { items: [{ text: "別の事", reason: "#13", weight: "low" }], learned: ["1万円"] })]));
  setCloneModelForTest(g.call);
  const second = startButtonRun(new Date("2026-12-10T03:00:00Z"), "wants");
  const out2 = await second.done;
  setCloneModelForTest(null);
  assert.equal(getRun(out2.id)!.learned, null);
  assert.deepEqual(learnedOf("2026-12-06T15:00:00.000Z", "2026-12-13T15:00:00.000Z"), ["週末は家族の予定を先に入れています"], "書いた回の物");
});

test("育ちの記録: 新しい週から6週。前の週との差・今週の印。古い方の何も無い週は出さない", () => {
  reset();
  const now = new Date("2026-12-16T03:00:00Z"); // 日本時間の12/16(水)。今週は 12/14〜
  assert.equal(GROWTH_WEEKS, 6);
  // 今週: 4つのうち3つ合った。先週: 2つのうち1つ。その前は何も無い
  for (const v of ["agreed", "agreed", "agreed", "differed"]) cardRow("judgment", { why: "", verdict: v }, "2026-12-15T03:00:00.000Z");
  for (const v of ["agreed", "differed"]) cardRow("judgment", { why: "", verdict: v }, "2026-12-08T03:00:00.000Z");
  const ws = growthWeeks(now);
  assert.equal(ws.length, 2, "何も無い古い週は出さない");
  assert.deepEqual(
    ws.map((w) => [w.label, w.current, w.agree.hit, w.agree.total, w.delta]),
    [
      ["12/14〜12/20", true, 3, 4, 25],
      ["12/7〜12/13", false, 1, 2, null],
    ]
  );
  assert.equal(growthWeeks(new Date("2026-11-02T03:00:00Z")).length, 1, "何も無くても今週は出す");
  // 6週目に数があれば、間の何も無い週も出す。7週目の数は出さず、6週目の差の元にだけ使う
  cardRow("judgment", { why: "", verdict: "agreed" }, "2026-11-10T03:00:00.000Z");
  const six = growthWeeks(now);
  assert.equal(six.length, 6);
  assert.equal(six[5].label, "11/9〜11/15");
  assert.deepEqual([six[4].agree.total, six[4].delta], [0, null], "数の無い週の差は無い");
  assert.equal(six[5].delta, null, "7週目に数が無ければ、差は無い");
  cardRow("judgment", { why: "", verdict: "differed" }, "2026-11-03T03:00:00.000Z");
  const again = growthWeeks(now);
  assert.equal(again.length, 6, "7週目は出さない");
  assert.equal(again[5].delta, 100, "7週目(0%)からの差");
  const w = growthWeek(weekStart(now), now);
  assert.equal(w.current, true);
  assert.equal(cloneState(now).growth[0].label, "12/14〜12/20");
});

test("育ちの1行: 先週の割合が前の週より上がった時(どちらも3つ以上)と、新しく任された時だけ、窓に1回ずつ出す", async () => {
  reset();
  const now = new Date("2026-12-16T03:00:00Z");
  assert.equal(GROWTH_MIN_JUDGED, 3);
  // 先週 3/3、その前 2/3 → 上がった
  for (const v of ["agreed", "agreed", "agreed"]) cardRow("judgment", { why: "", verdict: v }, "2026-12-08T03:00:00.000Z");
  for (const v of ["agreed", "agreed", "differed"]) cardRow("judgment", { why: "", verdict: v }, "2026-12-01T03:00:00.000Z");
  const c = growthCandidates(now);
  assert.deepEqual(c, [{ key: "rate:2026-12-06", text: "12/7〜12/13の週は、あなたと答えが合った割合が 100% でした(前の週 67%。33ポイント上がりました)" }]);
  assert.equal(postGrowthLines(now), 1);
  assert.equal(postGrowthLines(now), 0, "同じ事は二度出さない");
  const lines = (chatView().conversation?.items ?? []).filter((i): i is Extract<ChatItem, { kind: "growth" }> => i.kind === "growth");
  assert.deepEqual(
    lines.map((l) => l.text),
    [c[0].text]
  );
  // 下がった週・少ない週は出さない
  reset();
  for (const v of ["agreed", "differed", "differed"]) cardRow("judgment", { why: "", verdict: v }, "2026-12-08T03:00:00.000Z");
  for (const v of ["agreed", "agreed", "differed"]) cardRow("judgment", { why: "", verdict: v }, "2026-12-01T03:00:00.000Z");
  assert.deepEqual(growthCandidates(now), []);
  reset();
  for (const v of ["agreed", "agreed"]) cardRow("judgment", { why: "", verdict: v }, "2026-12-08T03:00:00.000Z");
  for (const v of ["agreed", "differed", "differed"]) cardRow("judgment", { why: "", verdict: v }, "2026-12-01T03:00:00.000Z");
  assert.deepEqual(growthCandidates(now), [], "先週が2つだけ");
  reset();
  for (const v of ["agreed", "agreed", "agreed"]) cardRow("judgment", { why: "", verdict: v }, "2026-12-08T03:00:00.000Z");
  for (const v of ["agreed", "differed"]) cardRow("judgment", { why: "", verdict: v }, "2026-12-01T03:00:00.000Z");
  assert.deepEqual(growthCandidates(now), [], "前の週が2つだけ");
  reset();
  for (const v of ["agreed", "agreed", "differed"]) cardRow("judgment", { why: "", verdict: v }, "2026-12-08T03:00:00.000Z");
  for (const v of ["agreed", "agreed", "differed"]) cardRow("judgment", { why: "", verdict: v }, "2026-12-01T03:00:00.000Z");
  assert.deepEqual(growthCandidates(now), [], "同じ割合");
  // 新しく任された種類(7日の内)。古い物は出さない
  reset();
  assert.equal(GROWTH_KIND_FRESH_MS, 7 * 86_400_000);
  const db = getDb();
  db.run(sql`INSERT INTO clone_kinds (kind, enabled, enabled_at) VALUES ('chief|route', 1, ${new Date(now.getTime() - 3_600_000).toISOString()})`);
  db.run(sql`INSERT INTO clone_kinds (kind, enabled, enabled_at) VALUES ('chief|order', 1, ${new Date(now.getTime() - 8 * 86_400_000).toISOString()})`);
  db.run(sql`INSERT INTO clone_kinds (kind, enabled, enabled_at, disabled_at) VALUES ('ai:x|question', 0, ${new Date(now.getTime() - 3_600_000).toISOString()}, ${now.toISOString()})`);
  const k = growthCandidates(now);
  assert.deepEqual(
    k.map((x) => x.text),
    ["「振り分け」を任されました。任された種類は、今 2つです"]
  );
  assert.equal(postGrowthLines(now), 1);
  assert.equal(postGrowthLines(now), 0);
});

test("育ちの1行の口: 窓を開いた時と、種類を任せた時に出す。任せるのは人間だけ(AI の鍵は 403)", async () => {
  reset();
  await withToken(async () => {
    // 振り分けの札を1枚出してから任せる
    cardRow("route", { seq: 1, to: "business", outcome: "used" }, new Date().toISOString());
    assert.equal((await chiefKindsPost(req("/api/chief/kinds", { method: "POST", body: { kind: "route", action: "enable" }, ai: true }))).status, 403);
    assert.equal(getDb().get<{ n: number }>(sql`SELECT count(*) AS n FROM clone_growth_lines`)!.n, 0);
    const res = await chiefKindsPost(req("/api/chief/kinds", { method: "POST", body: { kind: "route", action: "enable" } }));
    assert.equal(res.status, 200);
    assert.equal(getDb().get<{ n: number }>(sql`SELECT count(*) AS n FROM clone_growth_lines`)!.n, 1);
    // やめても1行は出さない
    await chiefKindsPost(req("/api/chief/kinds", { method: "POST", body: { kind: "route", action: "disable" } }));
    assert.equal(getDb().get<{ n: number }>(sql`SELECT count(*) AS n FROM clone_growth_lines`)!.n, 1);
    // 段3の質問の種類も、任せた時に出す
    const t = task();
    getDb().run(sql`INSERT INTO clone_drafts (target_kind, target_id, task_id, ai, draft, reason, status, created_at) VALUES ('question', '77', ${t.id}, ${`ai:${BIZ}`}, '{}', '#1', 'pending', ${new Date().toISOString()})`);
    const k = await kindsPost(req("/api/clone/kinds", { method: "POST", body: { kind: `ai:${BIZ}|question`, action: "enable" } }));
    assert.equal(k.status, 200);
    assert.equal(getDb().get<{ n: number }>(sql`SELECT count(*) AS n FROM clone_growth_lines`)!.n, 2);
    // 窓を開いた時(先週の割合が上がった週)
    for (const v of ["agreed", "agreed", "agreed"]) cardRow("judgment", { why: "", verdict: v }, new Date(weekStart(new Date()).getTime() - 3 * 86_400_000).toISOString());
    for (const v of ["agreed", "differed", "differed"]) cardRow("judgment", { why: "", verdict: v }, new Date(weekStart(new Date()).getTime() - 10 * 86_400_000).toISOString());
    const st = (await (await chatGet(req("/api/chat"))).json()) as { conversation: { items: { kind: string; text?: string }[] } };
    assert.equal(getDb().get<{ n: number }>(sql`SELECT count(*) AS n FROM clone_growth_lines`)!.n, 3);
    const shown = st.conversation.items.filter((i) => i.kind === "growth");
    assert.equal(shown.length, 1, "開いている話に出す");
    assert.match(shown[0].text ?? "", /あなたと答えが合った割合が 100% でした\(前の週 33%。67ポイント上がりました\)/);
  });
});

// ---- 窓と窓の外の知り合わせ ----

test("窓の外でした事: 前に話してから(初めては24時間、長くて7日)の数と番号だけ。中身は写さない。何も無ければ書かない", () => {
  reset();
  assert.deepEqual([DIGEST_DEFAULT_MS, DIGEST_MAX_MS, DIGEST_REFS], [24 * 3_600_000, 7 * 86_400_000, 3]);
  const now = new Date("2026-12-12T03:00:00Z");
  assert.equal(digestFrom(null, now), new Date(now.getTime() - 24 * 3_600_000).toISOString());
  assert.equal(digestFrom("2026-12-01T00:00:00.000Z", now), new Date(now.getTime() - 7 * 86_400_000).toISOString());
  assert.equal(digestFrom("2026-12-12T01:00:00.000Z", now), "2026-12-12T01:00:00.000Z");
  assert.equal(digestFrom("壊れた", now), new Date(now.getTime() - 7 * 86_400_000).toISOString());
  assert.deepEqual(backgroundDigest("2026-12-12T01:00:00.000Z", now), []);
  const since = "2026-12-12T01:00:00.000Z";
  const inside = "2026-12-12T02:00:00.000Z";
  const before = "2026-12-12T00:00:00.000Z";
  draftRow("pending", null, inside);
  draftRow("pending", null, inside, "report");
  draftRow("pending", null, before);
  for (let i = 0; i < 4; i++) answerRow(inside, null, `答え${i}`);
  answerRow(before, null, "古い答え");
  const asks = proposeAsks([q("秘密の中身の質問"), q("二つ目"), q("三つ目")], [], null, new Date(inside));
  answerAsk(asks.added[0].id, "人間の長い答えの中身", new Date(inside));
  dismissAsk(asks.added[2].id, new Date(inside));
  getDb().run(sql`INSERT INTO chat_proposals (conversation_id, message_id, title, description, assignee, kind, created_at) VALUES (${conv()}, 0, '提案', '中身', 'human', 'judgment', ${inside})`);
  getDb().run(sql`INSERT INTO chat_proposals (conversation_id, message_id, title, description, assignee, kind, created_at) VALUES (${conv()}, 5, '窓の判断', '中身', 'human', 'judgment', ${inside})`);
  getDb().run(sql`INSERT INTO clone_wants (text, reason, weight, status, original_text, original_weight, created_by, created_at, updated_at)
    VALUES ('人間が足した', 'x', 'low', 'decided', '人間が足した', 'low', 'human', ${inside}, ${inside})`);
  const t = task();
  getDb().run(sql`INSERT INTO chief_nudges (bottleneck_id, task_id, owner, line, at) VALUES (1, ${t.id}, 'ai', 'x', ${inside})`);
  getDb().run(sql`INSERT INTO chief_nudges (bottleneck_id, task_id, owner, line, at) VALUES (1, ${t.id}, 'human', 'x', ${inside})`);
  proposeWants([{ text: "表の案", reason: "#1", weight: "low" }], null, new Date(inside));
  proposeNotes([{ text: "決まりの案", why: "x" }], null, new Date(inside));
  getDb().run(sql`INSERT INTO clone_growth_lines (key, text, conversation_id, created_at) VALUES ('k', '育ちの1行', 1, ${inside})`);
  const lines = backgroundDigest(since, now);
  assert.equal(lines[0], "窓の外でした事(2026-12-12(土) 10:00 から):");
  assert.ok(lines.includes("- AI の質問と報告への答えの下書き: 2件(質問 1・報告 1)"), lines.join("\n"));
  assert.ok(lines.some((l) => /^- 任された質問に答えた: 4件\(#\d+「答え3」・#\d+「答え2」・#\d+「答え1」ほか\)$/.test(l)), lines.join("\n"));
  assert.ok(lines.includes("- 人間への質問: 作った 3件・答えてもらった 1件・まだ答えの無い物 1件(答えは get_mind の「あなたの言葉」)"), lines.join("\n"));
  assert.ok(lines.includes("- 今の詰まりへの判断の札: 1枚(窓に出した)"));
  assert.ok(lines.some((l) => /^- 今の詰まりをつついた: 2回\(#\d+\(人間の画面に1行\)・#\d+\(AI にコメント\)\)$/.test(l)), lines.join("\n"));
  assert.ok(lines.includes("- やりたい事の表の案 1件・自分の決まりの案 1件(秘書の画面で人間が決める)"));
  assert.ok(lines.includes("- 窓に出した育ちの1行: 育ちの1行"));
  const all = lines.join("\n");
  for (const s of ["秘密の中身の質問", "人間の長い答えの中身", "古い答え"]) assert.ok(!all.includes(s), `写さない: ${s}`);
});

test("窓の外でした事を、窓の【アプリ】の文で伝える。前に話した後の物だけで、2回目は繰り返さない", async () => {
  reset();
  assert.equal(lastTalkAt(), null);
  const f = fake(() => reply([text("はい。")], "end_turn"));
  setChatModelForTest(f.call);
  await turn("おはよう");
  assert.equal(lastUserText(f.sent[0]).split("\n").length, 1, "何も無い時は、日時の1行だけ");
  const talked = lastTalkAt();
  assert.ok(talked);
  draftRow("pending", null, new Date(Date.parse(talked!) + 1000).toISOString());
  await turn("下書きは?", new Date(Date.parse(talked!) + 60_000));
  assert.match(lastUserText(f.sent[1]), /\n窓の外でした事\(.* から\):\n- AI の質問と報告への答えの下書き: 1件\(質問 1・報告 0\)$/);
  await turn("ほかには?", new Date(Date.parse(talked!) + 120_000));
  assert.ok(!lastUserText(f.sent[2]).includes("窓の外でした事"), "前に話した後の物だけ");
  setChatModelForTest(null);
});

test("窓で決めた事: 覚えた事・判断の答え・振り分けと順番の札の答えだけ(この7日・15件まで)。話の文は渡さない", () => {
  reset();
  assert.deepEqual([DECISION_DAYS, DECISIONS_READ], [7, 15]);
  const now = new Date("2026-12-12T03:00:00Z");
  const recent = "2026-12-11T03:00:00.000Z";
  const old = "2026-12-01T03:00:00.000Z";
  const c = conv();
  getDb().run(sql`INSERT INTO chat_messages (conversation_id, role, content, text, created_at) VALUES (${c}, 'user', '[]', '人間の話の中身', ${recent})`);
  addHumanNote("平日の夜は家の用事", "窓の話", "chat", null, new Date(recent));
  addHumanNote("質問の答えは入れない", "質問への答え", "answer", null, new Date(recent));
  addHumanNote("古い覚えた事", "窓の話", "chat", null, new Date(old));
  cardRow("judgment", { why: "", verdict: "agreed" }, recent, "夕飯", "家で作る", c);
  cardRow("judgment", { why: "", verdict: "differed", answer: "外で食べる" }, recent, "土曜", "休む", c);
  cardRow("judgment", { why: "" }, null, "答えていない", "x", c);
  cardRow("judgment", { why: "" }, recent, "印の無い判断", "x", c);
  cardRow("route", { seq: 12, to: "business", outcome: "edited", applied: { to: "dev" } }, recent, "t", "w", c);
  cardRow("route", { seq: 13, to: "private", outcome: "direct" }, recent, "t", "w", c);
  cardRow("order", { items: [{ seq: 5, from: 3, to: 1 }], outcome: "wrong", answer: "P2 でよい" }, recent, "t", "w", c);
  cardRow("route", { seq: 14, to: "private" }, recent, "t", "w", c);
  cardRow("judgment", { why: "", verdict: "agreed" }, old, "古い判断", "x", c);
  const lines = chatDecisions(now);
  const all = lines.join("\n");
  for (const s of [
    "覚えた: 「平日の夜は家の用事」",
    "判断「夕飯 → 家で作る」: そのとおり",
    "判断「土曜 → 休む」: 違う(本当は「外で食べる」)",
    "振り分け #12 → 開発AI: 人間が変えて当てた",
    "振り分け #13 → プライベートAI: 任されていて、秘書が当てた",
    "順番 #5 P3→P1: 秘書が当てた後、人間が「違う」と言った(本当は「P2 でよい」)",
  ])
    assert.ok(all.includes(s), `${s}\n${all}`);
  assert.equal(lines.length, 6);
  for (const s of ["人間の話の中身", "質問の答えは入れない", "古い覚えた事", "答えていない", "印の無い判断", "古い判断", "#14"]) assert.ok(!all.includes(s), `入れない: ${s}`);
  assert.match(lines[0], /^12-11 /, "日付を頭に付ける");
  // 15件まで
  for (let i = 0; i < 20; i++) cardRow("judgment", { why: "", verdict: "agreed" }, recent, `判断${i}`, "x", c);
  assert.equal(chatDecisions(now).length, 15);
  // 窓の外の5つの回の最初の発言に入る
  const sec = decisionsSection(now);
  assert.match(sec, /^## 窓で人間が決めた事\(この7日。新しい順に15件。決めた事だけで、話の文は入れていない\)\n- /);
  assert.ok(wantsContext(now, "weekly").includes("## 窓で人間が決めた事"));
  assert.ok(reviewContext(now, reviewStats(now)).includes("## 窓で人間が決めた事"));
  assert.ok(draftsContext(now, "hourly", []).includes("## 窓で人間が決めた事"));
  assert.ok(asksContext(now, "hourly", [], 3).includes("## 窓で人間が決めた事"));
  reset();
  assert.equal(decisionsSection(now), "## 窓で人間が決めた事(この7日。新しい順に0件。決めた事だけで、話の文は入れていない)\n(ありません)");
});

test("提案の回の最初の発言にも、窓で決めた事を渡す", () => {
  reset();
  const now = new Date();
  cardRow("judgment", { why: "", verdict: "agreed" }, new Date(now.getTime() - 3_600_000).toISOString(), "夕飯", "家で作る");
  const t = task();
  const target = { task: t, b: { id: 1, planKey: "k", planTitle: "計画", taskId: t.id, status: "active", setAt: now.toISOString(), endedAt: null, quietAt: null }, plan: null, family: false } as unknown as ProposeTarget;
  const first = proposeContext(now, target);
  assert.ok(first.includes("## 窓で人間が決めた事"), first.slice(-300));
  assert.ok(first.includes("判断「夕飯 → 家で作る」: そのとおり"));
});

test("名前の出る所: つつきのコメントは「秘書より」(残る文なので役の名前)。AI が変えた物の秘書の答えは、今の呼び名", () => {
  reset();
  assert.match(nudgeComment({ seq: 5, title: "見積もり" }, "計画", 3, []), /^秘書より\(人間のコメントではありません\)\n/);
  const t = task();
  recordCloneAnswer({ taskId: t.id, seq: t.seq, title: t.title, question: "どちらにしますか", answer: "A" });
  const label = () => listAiChanges({ all: true }).find((i) => i.kind === "clone_answer" && i.taskId === t.id)!.actorLabel;
  assert.equal(label(), "秘書");
  setSecretaryName("さくら");
  assert.equal(label(), "さくら");
  setSecretaryName("秘書");
});

// ---- レビューの直し(#1371) ----

test("育ちの1行: 古い話に出した後で話が替わっても(6時間あいた・新しい話)、新しい話へ移して見える", async () => {
  reset();
  const db = getDb();
  const f = fake(() => reply([text("はい。")], "end_turn"));
  setChatModelForTest(f.call);
  const t0 = new Date("2026-12-12T00:00:00Z");
  await turn("朝のあいさつ", t0);
  const old = chatView().conversation!.id;
  // 人間が話した後に出した1行と、話す前に出した1行
  db.run(sql`INSERT INTO clone_growth_lines (key, text, conversation_id, created_at) VALUES ('before', '話す前の1行', ${old}, ${new Date(t0.getTime() - 60_000).toISOString()})`);
  db.run(sql`INSERT INTO clone_growth_lines (key, text, conversation_id, created_at) VALUES ('after', '話した後の1行', ${old}, ${new Date(t0.getTime() + 3_600_000).toISOString()})`);
  // 7時間後に話す → 6時間あいたので新しい話。話した後の1行は、新しい話へ移る
  await turn("夜の話", new Date(t0.getTime() + 7 * 3_600_000));
  const now1 = chatView().conversation!;
  assert.notEqual(now1.id, old);
  const growthOf = (items: ChatItem[]) => items.filter((i): i is Extract<ChatItem, { kind: "growth" }> => i.kind === "growth").map((i) => i.text);
  assert.deepEqual(growthOf(now1.items), ["話した後の1行"]);
  assert.equal(db.get<{ c: number }>(sql`SELECT conversation_id AS c FROM clone_growth_lines WHERE key = 'before'`)!.c, old, "人間が見て話した前の1行は、前の話に残す");
  // 「新しい話」で閉じた後に出した1行も、次の話しかけで新しい話へ移る
  db.run(sql`INSERT INTO clone_growth_lines (key, text, conversation_id, created_at) VALUES ('later', '閉じる前の1行', ${now1.id}, ${new Date(t0.getTime() + 8 * 3_600_000).toISOString()})`);
  closeConversation(new Date(t0.getTime() + 8 * 3_600_000 + 60_000));
  await turn("新しい話で", new Date(t0.getTime() + 9 * 3_600_000));
  const now2 = chatView().conversation!;
  assert.notEqual(now2.id, now1.id);
  assert.deepEqual(growthOf(now2.items), ["閉じる前の1行"]);
  // 秘書長(アプリ)の答えていない札も、「新しい話」の後に移る
  db.run(sql`INSERT INTO chat_proposals (conversation_id, message_id, title, description, assignee, kind, created_at) VALUES (${now2.id}, 0, '提案', '中身', 'human', 'judgment', ${new Date(t0.getTime() + 9 * 3_600_000 + 1000).toISOString()})`);
  closeConversation(new Date(t0.getTime() + 10 * 3_600_000));
  const third = conversationForTurn(new Date(t0.getTime() + 10 * 3_600_000 + 60_000));
  assert.equal(db.get<{ c: number }>(sql`SELECT conversation_id AS c FROM chat_proposals WHERE title = '提案'`)!.c, third.id);
  setChatModelForTest(null);
});

test("毎時の質問の回: 失敗の後は、6時間たてば同じ日でも試し直す(続けて聞く回の失敗も)", () => {
  reset();
  decideWant();
  // 日本時間の12/11 09:00 に失敗
  const failAt = new Date("2026-12-11T00:00:00Z");
  for (const trigger of ["hourly", "chain"] as const) {
    getDb().run(sql`DELETE FROM clone_runs`);
    const run = claimRun("asks", trigger, failAt)!;
    finishRun(run.id, { status: "failed", error: "x" }, failAt);
    assert.equal(asksDue(new Date(failAt.getTime() + 3 * 3_600_000)), false, `${trigger}: 6時間の内(12:00)`);
    assert.equal(asksDue(new Date(failAt.getTime() + 6 * 3_600_000 + 60_000)), true, `${trigger}: 6時間たった(15:01。同じ日)`);
  }
  // うまくいって満足した回の後は、同じ日は動かない(前と同じ)
  getDb().run(sql`DELETE FROM clone_runs`);
  const ok = claimRun("asks", "hourly", failAt)!;
  finishRun(ok.id, { status: "ok", summary: "x", satisfied: true }, failAt);
  assert.equal(asksDue(new Date(failAt.getTime() + 7 * 3_600_000)), false);
});

test("バックアップの写し: API の鍵と入れた時刻は消し、秘書の呼び名と「今日はここまで」の日は残す", () => {
  reset();
  setChatKey("sk-ant-api03-backupsecretbackupsecret1371");
  setSecretaryName("さくら");
  stopAsksToday(new Date("2026-12-11T03:00:00Z"));
  getDb().run(sql`INSERT INTO chat_settings (key, value) VALUES ('future_secret', 'himitsu-1371')`);
  assert.deepEqual([...BACKUP_KEEP_SETTINGS], ["secretary_name", "asks_stop_day"]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-scrub-1371-"));
  const file = path.join(dir, "copy.db");
  try {
    getDb().run(sql.raw(`VACUUM INTO '${file}'`));
    scrubChatSecrets(file);
    const db = new Database(file);
    const rows = db.prepare("SELECT key, value FROM chat_settings ORDER BY key").all() as { key: string; value: string }[];
    db.close();
    assert.deepEqual(rows, [
      { key: "asks_stop_day", value: "2026-12-11" },
      { key: "secretary_name", value: "さくら" },
    ]);
    const bytes = fs.readFileSync(file);
    for (const s of ["backupsecretbackupsecret1371", "himitsu-1371"]) assert.ok(!bytes.includes(s), `消した行の跡も残らない: ${s}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(secretaryName(), "さくら", "元のデータベースは変えない");
  setSecretaryName("秘書");
  resumeAsks();
});

test("質問の一覧の口: 今日はここまでの日は、答えていない質問を返さない(窓と数の口と同じ)", async () => {
  reset();
  proposeAsks([q("一覧の質問")], [], null, new Date());
  await withToken(async () => {
    assert.equal((await asksGet(req("/api/clone/asks", { ai: true }))).status, 403);
    const before = (await (await asksGet(req("/api/clone/asks"))).json()) as { asks: unknown[]; count: number };
    assert.deepEqual([before.asks.length, before.count], [1, 1]);
    stopAsksToday();
    const after = (await (await asksGet(req("/api/clone/asks"))).json()) as { asks: unknown[]; count: number };
    assert.deepEqual([after.asks.length, after.count], [0, 0]);
    resumeAsks();
  });
});

test("書き手の名前: 秘書(clone・chief)は、渡した呼び名で出す。渡さなければ「秘書」(描く時に端末の値を読まない)", () => {
  assert.deepEqual(actorInfo("clone"), { kind: "system", label: "秘書" });
  assert.deepEqual(actorInfo("chief"), { kind: "system", label: "秘書" });
  assert.deepEqual(actorInfo("chief", "さくら"), { kind: "system", label: "さくら" });
  assert.deepEqual(actorInfo("clone", "さくら"), { kind: "system", label: "さくら" });
  assert.deepEqual(actorInfo("human", "さくら"), { kind: "human", label: "自分" });
});

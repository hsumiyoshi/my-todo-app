/**
 * #1261: クローンの段1。人間のやりたい事の表を、クローン(Claude API)が案にし、人間が決める。
 * 人間が決めた事: 段は3つで、今は段1だけ。読む物は受付と同じに全部。ふり返りは週1。費用は受付と同じ月200ドルの中。
 * クローンは何も決めない・送らない・消さない。書くのは自分の表だけ(タスク・コメント・質問には書かない)。
 * Claude API は偽のモデル(setCloneModelForTest)で受ける。本物には送らない
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { addComment, createTask } from "../lib/tasks";
import { saveReflection } from "../lib/reflections";
import { monthSpend, recordUsage } from "../lib/chat/cost";
import { CHAT_MODEL, type ModelCall, type ModelReply } from "../lib/chat/turn";
import {
  actOnNote,
  actOnWant,
  claimRun,
  getWant,
  hasMoney,
  listNotes,
  listRuns,
  listWants,
  pendingCount,
  proposeNotes,
  proposeWants,
  runningRun,
  STALE_ERROR,
  SUMMARY_MAX,
  wantStats,
  WANTS_PER_RUN,
  type Want,
} from "../lib/clone/store";
import {
  CLONE_MAX_READS,
  CLONE_RESERVE_USD,
  CloneBusyError,
  kickWeekly,
  RETRY_MS,
  runWeekly,
  setCloneModelForTest,
  skipReason,
  startButtonRun,
  weeklyDue,
  weeklyInFlight,
  WEEK_MS,
} from "../lib/clone/run";
import { PROPOSE_NOTES, PROPOSE_WANTS, READ_TOOL_NAMES, REVIEW_TOOLS, WANTS_TOOLS } from "../lib/clone/tools";
import { CLONE_REVIEW_SYSTEM, CLONE_WANTS_SYSTEM } from "../lib/clone/prompt";
import { GET as cloneGet } from "../app/api/clone/route";
import { GET as countGet } from "../app/api/clone/count/route";
import { POST as runPost } from "../app/api/clone/run/route";
import { POST as wantPost } from "../app/api/clone/wants/[id]/route";
import { POST as notePost } from "../app/api/clone/notes/[id]/route";

const USAGE = { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
// 1回 = 1000 × 4 + 500 × 20 = 14000 / 100万 = 0.014 ドル
const CALL_USD = 0.014;
const reply = (content: unknown[], stop = "tool_use"): ModelReply => ({ content, stop_reason: stop, model: CHAT_MODEL, usage: USAGE });
const use = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input });
const text = (t: string) => ({ type: "text", text: t, citations: null });

type Sent = {
  model: string;
  max_tokens: number;
  output_config: { effort: string };
  system: { text: string }[];
  tools: { name: string }[];
  messages: { role: string; content: { type: string; text?: string; content?: string; tool_use_id?: string; is_error?: boolean }[] }[];
};
/** 送られた形を残し、handler の返事を返す偽のモデル */
function fake(handler: (p: Sent, i: number) => ModelReply): { call: ModelCall; sent: Sent[] } {
  const sent: Sent[] = [];
  const call: ModelCall = async (params) => {
    const p = JSON.parse(JSON.stringify(params)) as Sent;
    sent.push(p);
    return handler(p, sent.length - 1);
  };
  return { call, sent };
}
/** 最初の発言(【アプリ】の文) */
const firstText = (p: Sent) => p.messages[0].content[0].text ?? "";
/** 最後の発言の道具の結果 */
const lastResults = (p: Sent) => p.messages.at(-1)!.content.filter((b) => b.type === "tool_result");

const item = (t: string, weight = "mid", reason = "#100 のコメント", extra: Record<string, unknown> = {}) => ({ text: t, reason, weight, ...extra });

function reset() {
  const db = getDb();
  for (const t of ["clone_wants", "clone_notes", "clone_runs", "chat_usage"]) db.run(sql.raw(`DELETE FROM ${t}`));
  setCloneModelForTest(null);
}
const runRow = (kind: string, trigger: string, status: string, startedAt: Date) =>
  getDb().run(sql`INSERT INTO clone_runs (kind, trigger, status, started_at, finished_at) VALUES (${kind}, ${trigger}, ${status}, ${startedAt.toISOString()}, ${status === "running" ? null : startedAt.toISOString()})`);
const wantsOf = (st: "proposed" | "decided" | "dropped") => listWants(st).map((w) => w.text);
const ago = (now: Date, ms: number) => new Date(now.getTime() - ms);
const DAY = 86_400_000;

/** 表を見直す回を、決めた案で1回動かす(ボタン) */
async function buttonRun(items: unknown[], now = new Date()) {
  const f = fake(() => reply([use("t1", "propose_wants", { items })]));
  setCloneModelForTest(f.call);
  const { done } = startButtonRun(now);
  const run = await done;
  setCloneModelForTest(null);
  return { run, sent: f.sent };
}

// ---- 表の形 ----

test("表の形: 3つの表と、費用の記録の source(既定は chat)", () => {
  reset();
  const db = getDb();
  const cols = (t: string) => db.all<{ name: string }>(sql.raw(`PRAGMA table_info(${t})`)).map((c) => c.name);
  for (const c of ["id", "text", "reason", "weight", "status", "original_text", "original_weight", "edited", "replaces_id", "run_id", "created_by", "created_at", "updated_at", "decided_at", "dropped_at"])
    assert.ok(cols("clone_wants").includes(c), `clone_wants.${c}`);
  for (const c of ["id", "text", "why", "status", "run_id", "created_by", "created_at", "updated_at"]) assert.ok(cols("clone_notes").includes(c), `clone_notes.${c}`);
  for (const c of ["id", "kind", "trigger", "status", "started_at", "finished_at", "usd", "summary", "error", "stats"]) assert.ok(cols("clone_runs").includes(c), `clone_runs.${c}`);
  assert.ok(cols("chat_usage").includes("source"));
  // 受付の記録(source を渡さない)は chat
  recordUsage({ at: new Date().toISOString(), conversationId: 1, model: CHAT_MODEL, tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, usd: 0.5 });
  assert.equal(db.get<{ source: string }>(sql`SELECT source FROM chat_usage`)!.source, "chat");
});

// ---- 案を残す・形を確かめる ----

test("案を残す: 案のまま・元の形を持つ・作ったのはクローン(人間の名前にしない)", () => {
  reset();
  const o = proposeWants([item("家族と出かける日を増やす", "high", "12/6 の聞き取り"), item("  体を\n動かす  ", "low")], 7, new Date("2026-12-09T00:00:00Z"));
  assert.equal(o.added.length, 2);
  const [a, b] = o.added;
  assert.equal(a.status, "proposed");
  assert.equal(a.originalText, "家族と出かける日を増やす");
  assert.equal(a.originalWeight, "high");
  assert.equal(a.edited, false);
  assert.equal(a.runId, 7);
  assert.equal(a.createdBy, "clone");
  assert.equal(a.decidedAt, null);
  // 改行と続く空白は1つにそろえる
  assert.equal(b.text, "体を 動かす");
  assert.equal(pendingCount(), 2);
});

test("形の違う案は外して数える: 長さ・重み・数・お金の額・言い直す元・形の無い物", () => {
  reset();
  const long = "あ".repeat(81);
  const o = proposeWants(
    [
      item("ちょうど80字".padEnd(80, "あ")),
      item(long),
      item(""),
      item("訳が無い", "mid", ""),
      item("訳が長い", "mid", "い".repeat(121)),
      item("訳がちょうど", "mid", "う".repeat(120)),
      item("重みが違う", "very"),
      item("毎月5万円を貯める"),
      item("お金の訳", "mid", "家計の 12,000 円"),
      item("全角の額", "mid", "＄３０の支出"),
      item("言い直す元が無い", "mid", "#1 のコメント", { replaces_id: 99999 }),
      item("言い直す元の形が違う", "mid", "#1 のコメント", { replaces_id: "3" }),
      "文字だけ",
      null,
    ],
    null
  );
  assert.deepEqual(
    o.added.map((w) => w.text),
    ["ちょうど80字".padEnd(80, "あ"), "訳がちょうど"]
  );
  assert.equal(o.invalid, 12);
  assert.equal(o.duplicate, 0);
  // 16件目からは、形が合っていても外す(1回に15件まで)
  reset();
  // 上限は人間に見せた数(15件)そのもので確かめる。定数と比べると、定数を変えても気付かない
  assert.equal(WANTS_PER_RUN, 15);
  const many = Array.from({ length: 17 }, (_, i) => item(`やりたい事 その${i + 1}`));
  const m = proposeWants(many, null);
  assert.equal(m.added.length, 15);
  assert.equal(m.invalid, 2);
  assert.ok(!hasMoney("円滑に話す") && hasMoney("¥500") && hasMoney("3千円") && hasMoney("100ドル"));
});

test("決まりの案も、お金の額を書いた物は外す(#1160 の写さない決まり)", () => {
  reset();
  const o = proposeNotes(
    [
      { text: "月に5,000円までの案だけを出す", why: "外した案が高かった" },
      { text: "高い案は出さない", why: "前の週に100ドル使った" },
      { text: "1回の会話でだけ出た事は出さない", why: "外した3件が1回だけの話" },
    ],
    null,
  );
  assert.deepEqual(
    o.added.map((n) => n.text),
    ["1回の会話でだけ出た事は出さない"],
  );
  assert.equal(o.invalid, 2);
});

test("重なる案は外す: 案・決めた物・新しく外した物・同じ回の先の案と、文が同じ物(全角と半角・句読点の違いは見ない)", () => {
  reset();
  proposeWants([item("本を読む"), item("早く寝る"), item("英語を話す")], null);
  const [read, sleep, en] = listWants("proposed");
  actOnWant(read.id, { action: "decide" });
  actOnWant(sleep.id, { action: "drop" });
  const o = proposeWants([item("本を、読む。"), item("早く寝る！"), item("ＥＮＧＬＩＳＨ"), item("英語を話す"), item("新しい事"), item("新しい 事")], null);
  assert.deepEqual(
    o.added.map((w) => w.text),
    ["ＥＮＧＬＩＳＨ", "新しい事"]
  );
  assert.equal(o.duplicate, 4);
  assert.ok(listWants("proposed").some((w) => w.id === en.id));
});

// ---- 人間が決める・直す・外す・戻す ----

test("決める・直す・外す・戻す: 直すと決まり、元の形と違えば edited。元に戻せば edited を外す", () => {
  reset();
  const now = new Date("2026-12-09T03:00:00Z");
  proposeWants([item("本を読む", "mid"), item("走る", "low"), item("早く寝る", "high"), item("絵を描く", "low")], null, now);
  const [read, run, sleep, draw] = listWants("proposed");
  const d = actOnWant(read.id, { action: "decide" }, now);
  assert.equal(d.status, "decided");
  assert.equal(d.edited, false);
  assert.equal(d.decidedAt, now.toISOString());
  // 決めた物をもう一度決めても変わらない
  assert.equal(actOnWant(read.id, { action: "decide" }, new Date("2026-12-10T00:00:00Z")).decidedAt, now.toISOString());
  // 文を直す
  const e = actOnWant(run.id, { action: "edit", text: "毎朝走る" }, now);
  assert.deepEqual([e.status, e.text, e.weight, e.edited, e.originalText], ["decided", "毎朝走る", "low", true, "走る"]);
  // 重みだけを直しても edited
  const h = actOnWant(sleep.id, { action: "edit", weight: "mid" }, now);
  assert.deepEqual([h.text, h.weight, h.edited], ["早く寝る", "mid", true]);
  // 元の形に戻すと edited は外れる。決めた時刻は最初のまま
  const back = actOnWant(run.id, { action: "edit", text: "走る", weight: "low" }, new Date("2026-12-11T00:00:00Z"));
  assert.equal(back.edited, false);
  assert.equal(back.decidedAt, now.toISOString());
  // 直す時の確かめ
  assert.throws(() => actOnWant(draw.id, { action: "edit", text: "  " }), /書いてください/);
  assert.throws(() => actOnWant(draw.id, { action: "edit", text: "あ".repeat(81) }), /80字/);
  assert.throws(() => actOnWant(draw.id, { action: "edit", weight: "top" }), /重み/);
  assert.throws(() => actOnWant(draw.id, { action: "edit", text: "本を読む" }), /もう決めてあります/);
  assert.throws(() => actOnWant(draw.id, { action: "fly" }), /action/);
  assert.throws(() => actOnWant(99999, { action: "decide" }), /見つかりません/);
  // 外す → 外した物は決められない → 戻すと案へ
  const dropped = actOnWant(draw.id, { action: "drop" }, now);
  assert.deepEqual([dropped.status, dropped.droppedAt], ["dropped", now.toISOString()]);
  assert.throws(() => actOnWant(draw.id, { action: "decide" }), /先に戻して/);
  assert.throws(() => actOnWant(draw.id, { action: "edit", text: "x" }), /先に戻して/);
  const undone = actOnWant(draw.id, { action: "undrop" }, now);
  assert.deepEqual([undone.status, undone.droppedAt], ["proposed", null]);
  // 決めた後に外した物は、戻すと決めた物へ
  actOnWant(read.id, { action: "drop" }, now);
  assert.equal(actOnWant(read.id, { action: "undrop" }, now).status, "decided");
  // 戻す先に同じ文があれば断る
  actOnWant(read.id, { action: "drop" }, now);
  proposeWants([item("ほかの言葉")], null, now);
  const other = listWants("proposed").find((w) => w.text === "ほかの言葉")!;
  actOnWant(other.id, { action: "edit", text: "本を読む" }, now);
  assert.throws(() => actOnWant(read.id, { action: "undrop" }), /もう決めてあります/);
});

test("言い直し(replaces_id): 決めた物にだけ出せる。決めると元を外す。外せば元は残る", () => {
  reset();
  proposeWants([item("本を読む", "mid"), item("ほかの案")], null);
  const [read, other] = listWants("proposed");
  actOnWant(read.id, { action: "decide" });
  // 決めていない物の言い直しは、形の違う案
  assert.equal(proposeWants([item("ほかの案の言い直し", "mid", "#2 のコメント", { replaces_id: other.id })], null).invalid, 1);
  const o = proposeWants([item("月に2冊、本を読む", "high", "11/30 の週次レビュー", { replaces_id: read.id })], null);
  assert.equal(o.added.length, 1);
  const re = o.added[0];
  assert.equal(re.replacesId, read.id);
  assert.equal(re.replacesText, "本を読む");
  // 同じ元の言い直しが、まだ見ていない案にあれば重なり
  assert.equal(proposeWants([item("本をたくさん読む", "mid", "#3", { replaces_id: read.id })], null).duplicate, 1);
  // 外すと、元は決めたまま
  actOnWant(re.id, { action: "drop" });
  assert.equal(getWant(read.id)!.status, "decided");
  // 出し直して決めると、元を外す
  const re2 = proposeWants([item("月に3冊、本を読む", "high", "#4", { replaces_id: read.id })], null).added[0];
  const decided = actOnWant(re2.id, { action: "decide" });
  assert.equal(decided.status, "decided");
  assert.equal(getWant(read.id)!.status, "dropped");
  // 元を外すのは、案のまま外した数には入れない(決めた後で外した物)
  assert.equal(wantStats(null).dropped, 1);
  // 直して決めた言い直しでも、元を外す
  const keep = proposeWants([item("走る")], null).added[0];
  actOnWant(keep.id, { action: "decide" });
  const re3 = proposeWants([item("毎朝走る", "mid", "#5", { replaces_id: keep.id })], null).added[0];
  actOnWant(re3.id, { action: "edit", text: "朝に走る" });
  assert.equal(getWant(keep.id)!.status, "dropped");
});

// ---- 数(アプリが数える) ----

test("数: そのまま・直した・外した・見ていない。割合は、判断した数が0なら null", () => {
  reset();
  assert.deepEqual(wantStats(null), { proposed: 0, asIs: 0, edited: 0, dropped: 0, pending: 0, asIsRate: null });
  const old = new Date("2026-11-01T00:00:00Z");
  const now = new Date("2026-12-09T00:00:00Z");
  const from = ago(now, WEEK_MS).toISOString();
  // 古い週: 2件出して、1件そのまま・1件外した
  proposeWants([item("古い1"), item("古い2")], null, old);
  const [o1, o2] = listWants("proposed");
  actOnWant(o1.id, { action: "decide" }, old);
  actOnWant(o2.id, { action: "drop" }, old);
  // この週: 5件出して、そのまま2・直して1・外した1・見ていない1
  proposeWants([item("新1"), item("新2"), item("新3"), item("新4"), item("新5")], null, ago(now, DAY));
  const fresh = listWants("proposed");
  actOnWant(fresh[0].id, { action: "decide" }, now);
  actOnWant(fresh[1].id, { action: "decide" }, now);
  actOnWant(fresh[2].id, { action: "edit", text: "新3を直した" }, now);
  actOnWant(fresh[3].id, { action: "drop" }, now);
  // 古い週に決めた物を、この週に外しても、この週の「外した」には入れない
  actOnWant(o1.id, { action: "drop" }, now);
  const week = wantStats(from);
  assert.deepEqual(week, { proposed: 5, asIs: 2, edited: 1, dropped: 1, pending: 1, asIsRate: 2 / 4 });
  const all = wantStats(null);
  assert.deepEqual(all, { proposed: 7, asIs: 3, edited: 1, dropped: 2, pending: 1, asIsRate: 3 / 6 });
  // 判断した物が無い週は null(0で割らない)
  assert.equal(wantStats(new Date("2027-01-01T00:00:00Z").toISOString()).asIsRate, null);
});

// ---- 週の回の時 ----

test("週の回の時: 動いた事が無い → 今。6日前 → まだ。7日前 → 今。種類ごとに見る", () => {
  reset();
  const now = new Date("2026-12-09T12:00:00Z");
  let d = weeklyDue(now);
  assert.deepEqual([d.review, d.wants, d.busy, d.nextAt], [true, true, false, now.toISOString()]);
  runRow("review", "weekly", "ok", ago(now, 6 * DAY));
  runRow("wants", "weekly", "ok", ago(now, 6 * DAY));
  d = weeklyDue(now);
  assert.deepEqual([d.review, d.wants], [false, false]);
  assert.equal(d.nextAt, new Date(ago(now, 6 * DAY).getTime() + WEEK_MS).toISOString());
  // ボタンの回は、週の回の時を動かさない
  runRow("wants", "button", "ok", ago(now, 1000));
  assert.equal(weeklyDue(now).wants, false);
  // ちょうど7日
  reset();
  runRow("review", "weekly", "ok", ago(now, WEEK_MS));
  runRow("wants", "weekly", "ok", ago(now, 6 * DAY));
  d = weeklyDue(now);
  assert.deepEqual([d.review, d.wants, d.nextAt], [true, false, now.toISOString()]);
  // 失敗・止めた後は24時間あける(費用を使い続けないため)
  reset();
  runRow("review", "weekly", "ok", ago(now, 8 * DAY));
  runRow("review", "weekly", "failed", ago(now, RETRY_MS - 60_000));
  runRow("wants", "weekly", "skipped", ago(now, RETRY_MS));
  d = weeklyDue(now);
  assert.deepEqual([d.review, d.wants], [false, true]);
});

test("週の回の時: 動いている回があれば待つ。30分を過ぎた印は、失敗にして待たない", () => {
  reset();
  const now = new Date();
  runRow("wants", "button", "running", ago(now, 29 * 60_000));
  assert.equal(weeklyDue(now).busy, true);
  assert.equal(claimRun("review", "weekly", now), null);
  assert.throws(() => startButtonRun(now), CloneBusyError);
  reset();
  runRow("wants", "button", "running", ago(now, 31 * 60_000));
  const d = weeklyDue(now);
  assert.equal(d.busy, false);
  assert.equal(d.review && d.wants, true);
  const stale = listRuns()[0];
  assert.deepEqual([stale.status, stale.error], ["failed", STALE_ERROR]);
  // 週の回が止まった時は、失敗と同じく24時間あける
  reset();
  runRow("review", "weekly", "running", ago(now, 31 * 60_000));
  assert.equal(weeklyDue(now).review, false);
  assert.equal(runningRun(now), null);
});

// ---- 動かさない時 ----

test("鍵が無い時は動かさず、訳を残す(ボタンと週の回)", async () => {
  reset();
  const saved = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  try {
    assert.match(skipReason() ?? "", /鍵がありません/);
    const { run } = startButtonRun();
    assert.deepEqual([run.kind, run.trigger, run.status], ["wants", "button", "skipped"]);
    assert.match(run.error ?? "", /鍵がありません/);
    const weekly = await runWeekly();
    assert.deepEqual(
      weekly.map((r) => [r.kind, r.status]),
      [
        ["review", "skipped"],
        ["wants", "skipped"],
      ]
    );
    // 止めた後は24時間あける(毎時の確かめで記録を増やし続けない)
    assert.deepEqual([weeklyDue().review, weeklyDue().wants], [false, false]);
  } finally {
    if (saved !== undefined) process.env.ANTHROPIC_API_KEY = saved;
  }
});

test("月の上限に近い時は動かさない(受付と合わせた額 + 見込み5ドル)。費用は source = clone で残り、月の合計に入る", async () => {
  reset();
  const at = new Date().toISOString();
  const cap = monthSpend().cap;
  recordUsage({ at, conversationId: 1, model: CHAT_MODEL, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, usd: cap - CLONE_RESERVE_USD - 0.01 });
  setCloneModelForTest(fake(() => reply([])).call);
  assert.equal(skipReason(), null);
  // クローンの回の費用は source = clone で残り、月の合計に入る
  const { run } = await buttonRun([item("本を読む")]);
  assert.equal(run.status, "ok");
  const rows = getDb().all<{ source: string; cost_usd: number; conversation_id: number | null }>(sql`SELECT source, cost_usd, conversation_id FROM chat_usage ORDER BY id`);
  assert.deepEqual(
    rows.map((r) => r.source),
    ["chat", "clone"]
  );
  assert.equal(rows[1].conversation_id, null);
  assert.ok(Math.abs(rows[1].cost_usd - CALL_USD) < 1e-9);
  assert.ok(Math.abs(run.usd - CALL_USD) < 1e-9, String(run.usd));
  assert.ok(Math.abs(monthSpend().usd - (cap - CLONE_RESERVE_USD - 0.01 + CALL_USD)) < 1e-9);
  // 合わせると上限を越えるので、次は動かさない
  setCloneModelForTest(fake(() => reply([])).call);
  assert.match(skipReason() ?? "", /上限/);
  const { run: skipped } = startButtonRun();
  assert.equal(skipped.status, "skipped");
  setCloneModelForTest(null);
});

// ---- 表を見直す回 ----

test("表を見直す回: 読む道具だけと propose_wants を渡す。モデルは受付と同じで、考える量は high", async () => {
  reset();
  const names = WANTS_TOOLS.map((t) => t.name);
  assert.deepEqual(names, [...names].sort());
  for (const n of ["get_day", "get_kakei", "get_lifelog", "get_task", "get_trade", "get_voice", "search_tasks", "search_voice", "get_comments", "get_plans", "get_reflections", "propose_wants"])
    assert.ok(names.includes(n), n);
  for (const n of ["propose_task", "propose_change", "propose_estimates", "propose_skill", "get_skill"]) assert.ok(!names.includes(n), n);
  assert.ok(!READ_TOOL_NAMES.has("propose_wants"));
  assert.deepEqual(
    REVIEW_TOOLS.map((t) => t.name),
    ["propose_notes"]
  );
  // strict の道具の上限(#1163): 省ける欄は合わせて24まで・道具は20まで
  const optional = (s: { properties?: Record<string, { items?: unknown }>; required?: string[] }): number =>
    Object.entries(s.properties ?? {}).reduce((n, [k, v]) => {
      const inner = (v.items as typeof s | undefined) ?? null;
      return n + ((s.required ?? []).includes(k) ? 0 : 1) + (inner ? optional(inner) : 0);
    }, 0);
  const strict = WANTS_TOOLS.filter((t) => (t as { strict?: boolean }).strict);
  assert.ok(strict.length <= 20);
  assert.ok(strict.map((t) => optional((t as unknown as { input_schema: Parameters<typeof optional>[0] }).input_schema)).reduce((a, b) => a + b, 0) <= 24);
  const { run, sent } = await buttonRun([item("本を読む")]);
  assert.equal(run.status, "ok");
  const p = sent[0];
  assert.equal(p.model, CHAT_MODEL);
  assert.equal(p.output_config.effort, "high");
  assert.equal(p.system[0].text, CLONE_WANTS_SYSTEM);
  assert.ok(!CLONE_WANTS_SYSTEM.includes("haruki") && !CLONE_REVIEW_SYSTEM.includes("haruki"));
  assert.deepEqual(
    p.tools.map((t) => t.name),
    names
  );
});

test("次の回は、採った決まり・人間の直し・外した物・決めた物(id つき)・見ていない案を読む", async () => {
  reset();
  proposeWants([item("走る", "low"), item("本を読む", "mid"), item("夜更かしする", "low"), item("まだ見ていない", "mid")], null);
  const [run, read, late] = listWants("proposed");
  actOnWant(run.id, { action: "edit", text: "毎朝走る", weight: "high" });
  actOnWant(read.id, { action: "decide" });
  actOnWant(late.id, { action: "drop" });
  const notes = proposeNotes([{ text: "1回の会話でだけ出た事は出さない", why: "外した3件が1回だけの話" }, { text: "採らない決まり", why: "例" }], null).added;
  actOnNote(notes[0].id, "adopt");
  const { sent } = await buttonRun([item("新しい案")]);
  const first = firstText(sent[0]);
  assert.match(first, /^【アプリ】今は \d{4}-\d{2}-\d{2}\(.\) \d{2}:\d{2} です。人間が「表を見直す」を押した回です。/);
  assert.ok(first.includes(`[id ${read.id}] 中: 本を読む`), first);
  assert.ok(first.includes(`[id ${run.id}] 高: 毎朝走る`), first);
  assert.ok(first.includes("「走る」(低) → 「毎朝走る」(高)"), first);
  assert.ok(first.includes("## 外したやりたい事") && first.includes("- 夜更かしする"), first);
  assert.ok(first.includes("中: まだ見ていない"), first);
  assert.ok(first.includes("- 1回の会話でだけ出た事は出さない"), first);
  assert.ok(!first.includes("採らない決まり"), "案のままの決まりは、決まりとして読ませない");
});

test("読む道具を使って案を出す。読むのは20回まで、21回目は断る。案を出したら回を終える", async () => {
  reset();
  const t = createTask({ title: "CL1261 ロボットの部品を選ぶ", status: "todo", assigneeType: "human" }, "human");
  addComment(t.id, "ロボットはやっぱり今年中に動かしたい", "human");
  saveReflection("2026-11-29", { concern: "ロボットが進まない", wish: "週末に時間を取る", letGo: "夜の動画" });
  const reads = ["get_comments", "get_reflections", "get_plans", "search_tasks", "get_task"];
  const inputs: Record<string, unknown> = { get_comments: { days: 30 }, get_reflections: {}, get_plans: {}, search_tasks: { query: "CL1261" }, get_task: { seq: t.seq } };
  const f = fake((p, i) => {
    if (i < 22) {
      const name = reads[i % reads.length];
      return reply([use(`r${i}`, name, inputs[name])]);
    }
    return reply([use("fin", "propose_wants", { items: [item("ロボットを今年中に動かす", "high", `#${t.seq} のコメント・11/29 の週次レビュー`)] })]);
  });
  setCloneModelForTest(f.call);
  const { done } = startButtonRun();
  const run = await done;
  setCloneModelForTest(null);
  assert.equal(run.status, "ok", run.error ?? "");
  assert.equal(f.sent.length, 23);
  const result = (i: number) => lastResults(f.sent[i + 1])[0];
  assert.match(String(result(0).content), /ロボットはやっぱり今年中に動かしたい/);
  assert.match(String(result(1).content), /ロボットが進まない/);
  assert.match(String(result(3).content), new RegExp(`#${t.seq} CL1261`));
  assert.equal(result(19).is_error, undefined);
  assert.equal(result(20).is_error, true);
  assert.match(String(result(20).content), new RegExp(`${CLONE_MAX_READS}回まで`));
  assert.match(run.summary ?? "", /案を1件出しました。読む道具を20回使いました。/);
  assert.ok(Math.abs(run.usd - 23 * CALL_USD) < 1e-9);
  assert.deepEqual(wantsOf("proposed"), ["ロボットを今年中に動かす"]);
});

test("回の中で、タスク・コメント・質問・受付の札には書かない(受付の札の道具も動かさない)", async () => {
  reset();
  const t = createTask({ title: "CL1261 書かない確かめ", status: "todo", assigneeType: "human" }, "human");
  addComment(t.id, "書かない確かめのコメント", "human");
  const tables = ["tasks", "activity_log", "questions", "chat_proposals", "chat_messages", "chat_conversations", "ai_changes", "plan_notes", "reflections"];
  const count = () => tables.map((tb) => getDb().get<{ n: number }>(sql.raw(`SELECT count(*) AS n FROM ${tb}`))!.n);
  const before = count();
  const f = fake((_, i) => {
    if (i === 0)
      return reply([
        use("a", "propose_task", { title: "作ってはいけない", description: "x", assignee: "human" }),
        use("b", "propose_change", { seq: t.seq, title: "変えてはいけない" }),
        use("c", "get_task", { seq: t.seq }),
      ]);
    return reply([use("d", "propose_wants", { items: [item("確かめる事")] })]);
  });
  setCloneModelForTest(f.call);
  await startButtonRun().done;
  const results = lastResults(f.sent[1]);
  assert.deepEqual(
    results.map((r) => r.is_error ?? false),
    [true, true, false]
  );
  assert.match(String(results[0].content), /propose_task という道具はありません/);
  // 週のふり返りと、続く表を見直す回も
  const r = fake((p) =>
    p.tools.some((x) => x.name === "propose_notes") ? reply([use("n", "propose_notes", { summary: "まとめ", notes: [] })]) : reply([use("w", "propose_wants", { items: [item("週の案")] })])
  );
  setCloneModelForTest(r.call);
  const weekly = await runWeekly();
  setCloneModelForTest(null);
  assert.deepEqual(
    weekly.map((x) => x.status),
    ["ok", "ok"]
  );
  assert.deepEqual(count(), before);
});

test("道具を使わずに終えたら一度だけ促す。それでも案が来なければ失敗にする。断られたら失敗", async () => {
  reset();
  // 促すと案が来る
  let f = fake((_, i) => (i === 0 ? reply([text("読み終えました")], "end_turn") : reply([use("w", "propose_wants", { items: [item("促された案")] })])));
  setCloneModelForTest(f.call);
  let run = await startButtonRun().done;
  assert.equal(run.status, "ok");
  assert.match(f.sent[1].messages.at(-1)!.content[0].text ?? "", /propose_wants を1回呼んで/);
  // 2回とも来ない
  f = fake(() => reply([text("はい")], "end_turn"));
  setCloneModelForTest(f.call);
  run = await startButtonRun().done;
  assert.equal(run.status, "failed");
  assert.match(run.error ?? "", /案を出さずに終わりました/);
  assert.equal(f.sent.length, 2);
  // 空の案は受け取らず、出し直してもらう
  f = fake((_, i) => reply([use(`e${i}`, "propose_wants", { items: i === 0 ? [] : [item("出し直した案")] })]));
  setCloneModelForTest(f.call);
  run = await startButtonRun().done;
  assert.equal(run.status, "ok");
  assert.equal(lastResults(f.sent[1])[0].is_error, true);
  // 安全の決まりで断られた
  f = fake(() => reply([], "refusal"));
  setCloneModelForTest(f.call);
  run = await startButtonRun().done;
  assert.deepEqual([run.status, /断りました/.test(run.error ?? "")], ["failed", true]);
  // 返事の形が崩れた(#1628)。中の案は使わず、1回だけ送り直す
  const broken = () => reply([use("b", "propose_wants", { items: [item("崩れた返事の案")] })], "schema_enforcement_failed");
  f = fake((_, i) => (i === 0 ? broken() : reply([use("w", "propose_wants", { items: [item("送り直した案")] })])));
  setCloneModelForTest(f.call);
  run = await startButtonRun().done;
  assert.equal(run.status, "ok");
  assert.deepEqual(f.sent[1].messages, f.sent[0].messages);
  assert.ok(!listWants("proposed").some((x) => x.text === "崩れた返事の案") && listWants("proposed").some((x) => x.text === "送り直した案"));
  f = fake(broken);
  setCloneModelForTest(f.call);
  run = await startButtonRun().done;
  assert.deepEqual([run.status, /形が続けて崩れました/.test(run.error ?? ""), f.sent.length], ["failed", true, 2]);
  // 呼び出しが失敗した
  setCloneModelForTest(async () => {
    throw new Error("boom");
  });
  run = await startButtonRun().done;
  assert.equal(run.status, "failed");
  assert.ok(run.error);
  setCloneModelForTest(null);
  // どの失敗の後も、次の回を始められる(動いている印が残らない)
  assert.equal(runningRun(), null);
});

test("形の違う案と重なる案は外し、記録の文に数を書く(回は止めない)", async () => {
  reset();
  proposeWants([item("前からある案")], null);
  const { run } = await buttonRun([item("前からある案"), item("新しい案"), item("毎月10万円使う"), item("重みが違う", "x")]);
  assert.equal(run.status, "ok");
  assert.equal(run.summary, "案を1件出しました。形が決まりと違う案を2件外しました。前からある物と重なる案を1件外しました。読む道具を0回使いました。");
  assert.deepEqual(wantsOf("proposed"), ["前からある案", "新しい案"]);
});

// ---- 週のふり返り ----

test("週のふり返り: 数はアプリが数えて渡す。まとめと決まりの案(3件まで)を残す。続けて表を見直す", async () => {
  reset();
  const now = new Date();
  proposeWants([item("そのまま"), item("直す"), item("外す")], null, ago(now, DAY));
  const [a, b, c] = listWants("proposed");
  actOnWant(a.id, { action: "decide" }, now);
  actOnWant(b.id, { action: "edit", text: "直した" }, now);
  actOnWant(c.id, { action: "drop" }, now);
  recordUsage({ at: ago(now, DAY).toISOString(), conversationId: null, model: CHAT_MODEL, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, usd: 1.25, source: "clone" });
  recordUsage({ at: ago(now, DAY).toISOString(), conversationId: 3, model: CHAT_MODEL, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, usd: 9, source: "chat" });
  const long = "ふり返り。".repeat(200);
  const notes = [
    { text: "決まり1", why: "訳1" },
    { text: "決まり2", why: "訳2" },
    { text: "", why: "空" },
    { text: "決まり3", why: "訳3" },
    { text: "決まり4", why: "訳4" },
  ];
  const f = fake((p) =>
    p.tools.some((t) => t.name === "propose_notes")
      ? reply([use("n", "propose_notes", { summary: long, notes })])
      : reply([use("w", "propose_wants", { items: [item("週の回の案")] })])
  );
  setCloneModelForTest(f.call);
  const runs = await runWeekly(now);
  setCloneModelForTest(null);
  assert.deepEqual(
    runs.map((r) => [r.kind, r.trigger, r.status]),
    [
      ["review", "weekly", "ok"],
      ["wants", "weekly", "ok"],
    ]
  );
  const review = runs[0];
  assert.equal(f.sent[0].system[0].text, CLONE_REVIEW_SYSTEM);
  assert.deepEqual(
    f.sent[0].tools.map((t) => t.name),
    [PROPOSE_NOTES.name]
  );
  assert.ok(f.sent[1].tools.some((t) => t.name === PROPOSE_WANTS.name));
  const first = firstText(f.sent[0]);
  assert.ok(first.includes("- そのまま決めた: この週 1件 / これまで 1件"), first);
  assert.ok(first.includes("- そのまま決めた割合: この週 33% / これまで 33%"), first);
  assert.ok(first.includes("- この週の窓の外の回の費用: 1.25ドル"), first);
  assert.ok(first.includes("「直す」(中) → 「直した」(中)"), first);
  assert.ok(first.includes("中: 外す。訳: #100 のコメント"), first);
  // まとめは600字まで。決まりは3件まで(形の違う物は外す)
  assert.equal(review.summary!.length, SUMMARY_MAX);
  assert.ok(review.summary!.endsWith("…"));
  assert.deepEqual(
    listNotes("proposed").map((n) => n.text),
    ["決まり1", "決まり2"]
  );
  assert.equal(review.stats!.week.asIs, 1);
  assert.equal(review.stats!.week.asIsRate, 1 / 3);
  assert.equal(review.stats!.weekUsd, 1.25);
  assert.deepEqual(review.stats!.notes, { added: 2, invalid: 3, duplicate: 0 });
  // 週の回は、次の週まで動かない
  const d = weeklyDue(now);
  assert.deepEqual([d.review, d.wants], [false, false]);
  // 採る・外す
  const [n1, n2] = listNotes("proposed");
  assert.equal(actOnNote(n1.id, "adopt").status, "adopted");
  assert.equal(actOnNote(n2.id, "drop").status, "dropped");
  assert.throws(() => actOnNote(n2.id, "adopt"), /外した決まり/);
  assert.throws(() => actOnNote(n1.id, "keep"), /action/);
  assert.equal(actOnNote(n1.id, "drop").status, "dropped");
  // 同じ文の決まりは、案と採った物にあれば重ねない
  proposeNotes([{ text: "決まり5", why: "x" }], null);
  assert.equal(proposeNotes([{ text: "決まり5", why: "y" }], null).duplicate, 1);
});

test("週のふり返り: まとめが空・notes が配列でない時は、出し直してもらう", async () => {
  reset();
  const f = fake((p, i) => {
    if (!p.tools.some((t) => t.name === "propose_notes")) return reply([use("w", "propose_wants", { items: [item("案")] })]);
    if (i === 0) return reply([use("a", "propose_notes", { summary: " ", notes: [] })]);
    if (i === 1) return reply([use("b", "propose_notes", { summary: "まとめ", notes: "なし" })]);
    return reply([use("c", "propose_notes", { summary: "まとめ\n\n\n\n次は短く", notes: [] })]);
  });
  setCloneModelForTest(f.call);
  const [review] = await runWeekly();
  setCloneModelForTest(null);
  assert.equal(review.status, "ok");
  assert.equal(review.summary, "まとめ\n\n次は短く");
  assert.equal(lastResults(f.sent[1])[0].is_error, true);
  assert.equal(lastResults(f.sent[2])[0].is_error, true);
});

test("毎時の確かめ: テストの中では自分から動かない。動かす時は、最初の回の印を返る前に付ける", async () => {
  reset();
  assert.equal(kickWeekly(), false);
  assert.equal(listRuns().length, 0);
  const f = fake((p) =>
    p.tools.some((t) => t.name === "propose_notes") ? reply([use("n", "propose_notes", { summary: "まとめ", notes: [] })]) : reply([use("w", "propose_wants", { items: [item("毎時の案")] })])
  );
  setCloneModelForTest(f.call);
  assert.equal(kickWeekly(new Date(), { evenInTests: true }), true);
  assert.equal(runningRun()?.kind, "review");
  // 動いている間は、もう1つ始めない
  assert.equal(kickWeekly(new Date(), { evenInTests: true }), false);
  await weeklyInFlight();
  setCloneModelForTest(null);
  assert.deepEqual(
    listRuns().map((r) => [r.kind, r.status]),
    [
      ["wants", "ok"],
      ["review", "ok"],
    ]
  );
  assert.equal(kickWeekly(new Date(), { evenInTests: true }), false);
});

// ---- 人間の口 ----

const req = (url: string, init: { method?: string; body?: unknown; ai?: boolean } = {}) =>
  new NextRequest(`http://localhost${url}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", ...(init.ai ? { authorization: "Bearer sk-1261", "x-actor-id": "claude-code:c1261" } : {}) },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
const params = (id: number) => ({ params: Promise.resolve({ id: String(id) }) });

test("口: 人間だけ。AI の鍵は 403。決める・直す・外す・戻す・採る・外すが返事の state に出る", async () => {
  reset();
  process.env.API_TOKEN = "sk-1261";
  try {
    assert.equal((await cloneGet(req("/api/clone", { ai: true }))).status, 403);
    assert.equal((await countGet(req("/api/clone/count", { ai: true }))).status, 403);
    assert.equal((await runPost(req("/api/clone/run", { method: "POST", body: { kind: "wants" }, ai: true }))).status, 403);
    proposeWants([item("口の案1"), item("口の案2"), item("口の案3")], null);
    const [a, b, c] = listWants("proposed");
    assert.equal((await wantPost(req(`/api/clone/wants/${a.id}`, { method: "POST", body: { action: "decide" }, ai: true }), params(a.id))).status, 403);
    assert.equal(getWant(a.id)!.status, "proposed");
    const n = proposeNotes([{ text: "口の決まり", why: "訳" }], null).added[0];
    assert.equal((await notePost(req(`/api/clone/notes/${n.id}`, { method: "POST", body: { action: "adopt" }, ai: true }), params(n.id))).status, 403);

    // 人間(開発の形では、鍵の無い呼び出しは人間)
    const g = (await (await cloneGet(req("/api/clone"))).json()) as { wants: { proposed: Want[] }; pending: number; running: boolean; nextWeeklyAt: string; keySet: boolean };
    assert.equal(g.wants.proposed.length, 3);
    assert.equal(g.pending, 4);
    assert.equal(g.running, false);
    // テストの中では、画面を開いても週の回は動かさない
    assert.equal(listRuns().length, 0);
    assert.deepEqual(await (await countGet(req("/api/clone/count"))).json(), { pending: 4 });
    const post = async (id: number, body: unknown) => wantPost(req(`/api/clone/wants/${id}`, { method: "POST", body }), params(id));
    let r = await post(a.id, { action: "decide" });
    assert.equal(r.status, 200);
    let body = (await r.json()) as { want: Want; state: { wants: { decided: Want[]; proposed: Want[]; dropped: Want[] } } };
    assert.equal(body.want.status, "decided");
    assert.deepEqual(
      body.state.wants.decided.map((w) => w.id),
      [a.id]
    );
    r = await post(b.id, { action: "edit", text: "口の案2を直した", weight: "high" });
    body = (await r.json()) as typeof body;
    assert.deepEqual([body.want.edited, body.want.weight], [true, "high"]);
    r = await post(c.id, { action: "drop" });
    body = (await r.json()) as typeof body;
    assert.deepEqual(
      body.state.wants.dropped.map((w) => w.id),
      [c.id]
    );
    r = await post(c.id, { action: "undrop" });
    body = (await r.json()) as typeof body;
    assert.ok(body.state.wants.proposed.some((w) => w.id === c.id));
    assert.equal((await post(c.id, { action: "edit", text: "" })).status, 400);
    assert.equal((await post(999999, { action: "decide" })).status, 400);
    assert.equal((await wantPost(req("/api/clone/wants/x", { method: "POST", body: { action: "decide" } }), { params: Promise.resolve({ id: "x" }) })).status, 400);
    const nr = await notePost(req(`/api/clone/notes/${n.id}`, { method: "POST", body: { action: "adopt" } }), params(n.id));
    assert.equal(((await nr.json()) as { note: { status: string } }).note.status, "adopted");
    assert.equal((await notePost(req(`/api/clone/notes/${n.id}`, { method: "POST", body: { action: "x" } }), params(n.id))).status, 400);
  } finally {
    delete process.env.API_TOKEN;
  }
});

test("口: 表を見直す。kind は wants だけ。動いている間は 409", async () => {
  reset();
  assert.equal((await runPost(req("/api/clone/run", { method: "POST", body: { kind: "review" } }))).status, 400);
  let release: () => void = () => {};
  const gate = new Promise<void>((ok) => (release = ok));
  setCloneModelForTest(async () => {
    await gate;
    return reply([use("w", "propose_wants", { items: [item("口から動かした案")] })]);
  });
  const r = await runPost(req("/api/clone/run", { method: "POST", body: { kind: "wants" } }));
  assert.equal(r.status, 202);
  const b = (await r.json()) as { run: { status: string; trigger: string }; state: { running: boolean } };
  assert.deepEqual([b.run.status, b.run.trigger, b.state.running], ["running", "button", true]);
  const again = await runPost(req("/api/clone/run", { method: "POST", body: { kind: "wants" } }));
  assert.equal(again.status, 409);
  release();
  for (let i = 0; i < 50 && runningRun(); i++) await new Promise((ok) => setTimeout(ok, 10));
  setCloneModelForTest(null);
  assert.equal(listRuns()[0].status, "ok");
  assert.deepEqual(wantsOf("proposed"), ["口から動かした案"]);
});

test("1回で使った額が上限(5ドル)に届いたら、次を呼ばずに止める。使った分は残る", async () => {
  reset();
  // 1回 = 1,000,000 × 4 + 100,000 × 20 = 600万 / 100万 = 6 ドル
  const big = { input_tokens: 1_000_000, output_tokens: 100_000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  const f = fake(() => ({ content: [use("r1", "search_tasks", { query: "ロボット" })], stop_reason: "tool_use", model: CHAT_MODEL, usage: big }));
  setCloneModelForTest(f.call);
  const { done } = startButtonRun(new Date());
  const run = await done;
  setCloneModelForTest(null);
  assert.equal(f.sent.length, 1, "上限に届いた後は呼ばない");
  assert.equal(run.status, "failed");
  assert.match(run.error ?? "", new RegExp(`1回の上限\\(${CLONE_RESERVE_USD}ドル\\)`));
  assert.ok(Math.abs(run.usd - 6) < 1e-9, "使った分は回に残る");
  assert.ok(Math.abs(monthSpend().usd - 6) < 1e-9, "月の合計にも入る");
});

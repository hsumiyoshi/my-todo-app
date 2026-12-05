/**
 * #1131 聞き取りの作り直し。人間は「聞き取りVIEWがカオスになってる」と書き、案 A・B・「意味で探す」を選んだ。
 * A: Omi の会話1つを1件にする。話すそばの文字起こしは下書きで、Omi の会話が届いたら取り込む(lib/voice/omiConversation.ts)
 * B: Omi の開発者API で、届いていない会話と全文を取り込む。止まったら朝のまとめで知らせる(lib/voice/omiApi.ts)
 * 意味で探す: Omi の検索を画面から呼ぶ
 * 会話の中身は、試しに作った物だけを使う。Omi への問い合わせは、偽の fetch で受ける
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getVoiceDb } from "../lib/voice/db";
import {
  deleteConversation,
  DRAFT_WAIT_SEC,
  GAP_SEC,
  getConversation,
  listConversations,
  markProcessed,
  pendingConversations,
  pendingCount,
  receiveOmiConversation,
  receiveSegments,
  searchConversations,
  setKeep,
  type VoiceConversation,
} from "../lib/voice/store";
import { ABSORB_AFTER_SEC, ABSORB_BEFORE_SEC, migrateLegacyOmi, parseOmiConversation } from "../lib/voice/omiConversation";
import {
  clearOmiKey,
  MANUAL_EVERY_MIN,
  omiKeyInfo,
  omiSyncStaleLine,
  omiSyncStatus,
  searchOmi,
  setOmiFetchForTest,
  setOmiKey,
  SYNC_EVERY_MIN,
  syncOmi,
  TRANSCRIPT_BUDGET,
} from "../lib/voice/omiApi";
import { markSeen, navNews } from "../lib/navNews";
import { issueSession, SESSION_COOKIE } from "../lib/auth";
import { GET as settingsGet, PUT as settingsPut } from "../app/api/voice/settings/route";
import { POST as syncRoute } from "../app/api/voice/sync/route";
import { GET as searchRoute } from "../app/api/voice/search/route";
import { runReminderJob } from "../lib/reminderJob";

const T0 = new Date("2031-06-01T01:00:00Z");
const at = (sec: number) => new Date(T0.getTime() + sec * 1000);
const iso = (sec: number) => at(sec).toISOString();
const KEY = "omi_dev_test1131abcdef";

const reset = () => {
  const db = getVoiceDb();
  for (const t of ["voice_segments", "voice_conversations", "voice_omi_summaries", "voice_omi_deleted"]) db.run(sql.raw(`DELETE FROM ${t}`));
  db.run(sql`DELETE FROM voice_meta WHERE key LIKE 'omi_%'`);
  setOmiFetchForTest(null);
};

/** 下書きを作る: sec の時刻に1文ずつ届く(文の長さは揃える) */
const draft = (prefix: string, secs: number[]) => {
  let id: number | null = null;
  for (const s of secs) id = receiveSegments({ segments: [{ id: `${prefix}-${s}`, text: `${prefix}${String(s).padStart(5, "0")}`, is_user: true }] }, at(s)).conversationId;
  return id!;
};
/** Omi の会話の送り。text を渡すと全文つき */
const omi = (id: string, fromSec: number, toSec: number, o: { text?: string[]; title?: string } = {}) => ({
  id,
  started_at: iso(fromSec),
  finished_at: iso(toSec),
  ...(o.text ? { transcript_segments: o.text.map((t, i) => ({ text: t, is_user: i === 0, start: i, end: i + 1 })) } : {}),
  structured: { title: o.title ?? `題 ${id}`, overview: `要約 ${id}` },
});
const conv = (id: number, now = at(100_000)) => getConversation(id, now)!;
const byOmi = (omiId: string, now = at(100_000)): VoiceConversation | null => {
  const r = getVoiceDb().get<{ id: number }>(sql`SELECT id FROM voice_conversations WHERE omi_id = ${omiId}`);
  return r ? getConversation(r.id, now) : null;
};
const texts = (c: VoiceConversation) => c.segments!.map((s) => s.text);

// ---- A: 下書きを取り込む ----

test("取り込む: Omi の全文が届いたら、同じ時刻の下書きの文は消し、下書きは画面に出さない。前のリンクは取り込んだ先へ", () => {
  reset();
  const d = draft("a", [0, 30, 60]);
  const r = receiveOmiConversation(omi("o-a", 0, 60, { text: ["Omi の全文1", "Omi の全文2"] }), at(300));
  const c = conv(r.id!);
  assert.deepEqual(texts(c), ["Omi の全文1", "Omi の全文2"], "同じ話を2つ持たない");
  const gone = conv(d);
  assert.equal(gone.state, "merged");
  assert.equal(gone.mergedInto, r.id);
  assert.equal(gone.chars, 0);
  assert.deepEqual(gone.segments, []);
  assert.deepEqual(listConversations(50, at(400)).map((x) => x.id), [r.id], "取り込んだ下書きは一覧に出さない");
  assert.deepEqual(searchConversations({}, at(400)).map((x) => x.id), [r.id], "画面の一覧(探す口)にも出さない");
});

test("取り込む: 時刻の幅は、前は短く後ろは長い(文は話してから数秒あとに届く)", () => {
  assert.ok(ABSORB_BEFORE_SEC < ABSORB_AFTER_SEC);
  assert.ok(ABSORB_AFTER_SEC < GAP_SEC, "隣の会話の文まで取らない");
  assert.equal(ABSORB_BEFORE_SEC, 15, "Omi とこちらの時計のずれの分");
  reset();
  // 1000〜1200秒の Omi の会話。下書き a は 984・990・1100秒の文(984秒は前の幅の外、990秒は内)
  const a = draft("c", [1000 - ABSORB_BEFORE_SEC - 1, 1000 - 10, 1100]);
  // 後ろの幅のちょうど端に届いた文(区切りの後なので、別の下書き)
  const tail = draft("e", [1200 + ABSORB_AFTER_SEC]);
  // 後ろの幅の外(次の会話)
  const next = draft("f", [1200 + ABSORB_AFTER_SEC + GAP_SEC + 1]);
  const r = receiveOmiConversation(omi("o-b", 1000, 1200, { text: ["全文"] }), at(2000));
  assert.deepEqual(texts(conv(a)), ["c00984"], "前の幅の外の文だけ、下書きに残る");
  assert.equal(conv(tail).state, "merged", "後ろの幅の端の文は取り込む");
  assert.deepEqual(texts(conv(next)), ["f01381"], "後ろの幅の外の文は残す");
  assert.deepEqual(texts(conv(r.id!)), ["全文"]);
});

test("取り込む: 下書きの一部だけ取り込んだ時は、残りの文で下書きを続ける。要約とタスクは、大半を取り込んだ時だけ引き継ぐ", () => {
  reset();
  // 30秒ごとに8文(0〜210秒)。Omi の会話は0秒の一瞬だけ → 幅に入るのは 0・30・60 の3文(半分より少ない)
  const d = draft("p", [0, 30, 60, 90, 120, 150, 180, 210]);
  markProcessed(d, { title: "下書きの題", summary: "下書きの要約", task_ids: ["task-p"] }, "ai:claude-code:voice", at(400));
  setKeep(d, true);
  const r = receiveOmiConversation(omi("o-p", 0, 0, { text: ["一瞬の全文"] }), at(500));
  const left = conv(d);
  assert.equal(left.state, "processed", "残った下書きは、そのまま");
  assert.deepEqual(texts(left).length, 5);
  assert.equal(left.startedAt, iso(90), "残った文の時刻に直す");
  const c = conv(r.id!);
  assert.equal(c.state, "closed", "端を取り込んだだけなら、要約を引き継がない(聞き取りAIが Omi の全文で要約する)");
  assert.deepEqual(c.taskIds, []);
  assert.equal(c.keep, true, "残す印は、文を1つでも取り込めば引き継ぐ");
});

test("取り込む: 要約済みの下書きの大半を取り込んだら、要約・タスク・日付の注記を引き継ぎ、聞き取りAIに回さない", () => {
  reset();
  const d = draft("q", [0, 30, 60]);
  markProcessed(d, { title: "下書きの題", summary: "下書きの要約", task_ids: ["task-q"], note_ids: [7] }, "ai:claude-code:voice", at(300));
  const r = receiveOmiConversation(omi("o-q", 0, 60, { text: ["全文"] }), at(400));
  const c = conv(r.id!);
  assert.equal(c.state, "processed");
  assert.equal(c.title, "下書きの題");
  assert.equal(c.summary, "下書きの要約");
  assert.deepEqual(c.taskIds, ["task-q"]);
  assert.deepEqual(c.noteIds, [7]);
  assert.equal(c.processedBy, "ai:claude-code:voice");
  assert.deepEqual(pendingConversations(5, at(5000)), [], "同じ話を2回要約しない");
  // 要約済みの会話に、もう1つ要約済みの下書きを取り込むと、要約をつなぐ
  const d2 = draft("r", [600, 630]);
  markProcessed(d2, { title: "後の題", summary: "後の要約", task_ids: ["task-r"] }, "ai:claude-code:voice", at(900));
  receiveOmiConversation(omi("o-q", 0, 640, { text: ["全文2"] }), at(1000));
  const c2 = conv(r.id!);
  assert.equal(c2.summary, "下書きの要約\n\n後の要約");
  assert.deepEqual(c2.taskIds, ["task-q", "task-r"]);
});

test("取り込む: Omi の全文が無い時は、下書きの文を Omi の会話へ移す。後で全文が届けば置き換える", () => {
  reset();
  const d = draft("m", [0, 30]);
  const r = receiveOmiConversation({ id: "o-m", started_at: iso(0), finished_at: iso(30), structured: { title: "全文の無い会話" } }, at(100));
  const c = conv(r.id!);
  assert.deepEqual(texts(c), ["m00000", "m00030"], "下書きの文を移す(消さない)");
  assert.equal(c.omiText, false);
  assert.equal(c.chars, 12);
  assert.equal(conv(d).state, "merged");
  receiveOmiConversation(omi("o-m", 0, 30, { text: ["Omi の全文"] }), at(200));
  const c2 = conv(r.id!);
  assert.deepEqual(texts(c2), ["Omi の全文"]);
  assert.equal(c2.omiText, true);
});

test("取り込む: ちょうど半分を取り込んだら、要約とタスクを引き継ぐ", () => {
  reset();
  const d = draft("h", [0, 30, 90, 120]);
  markProcessed(d, { title: "半分", summary: "半分の要約", task_ids: ["task-h"] }, "ai:claude-code:voice", at(400));
  // 幅は -15〜(0+60)秒: 0・30 の2文(4文のうち半分)
  const r = receiveOmiConversation(omi("o-h", 0, 0, { text: ["全文"] }), at(500));
  assert.equal(conv(d).chars > 0, true);
  assert.deepEqual(conv(r.id!).taskIds, ["task-h"]);
  assert.equal(conv(r.id!).state, "processed");
});

test("Omi が捨てた会話: 人間か聞き取りAIの手が付いた会話・下書きの文を持つ会話は残し、Omi の要約だけ消す", () => {
  reset();
  const discard = (id: string, from: number, to: number) =>
    receiveOmiConversation({ id, started_at: iso(from), finished_at: iso(to), discarded: true, structured: {} }, at(to + 50));
  // 1) 聞き取りAIが要約した(タスクは無い)
  const a = receiveOmiConversation(omi("o-da", 0, 10, { text: ["全文"] }), at(20)).id!;
  markProcessed(a, { title: "t", summary: "s" }, "ai:claude-code:voice", at(30));
  discard("o-da", 0, 10);
  assert.ok(getConversation(a), "要約した会話");
  // 2) 人間が残す印を付けた
  const b = receiveOmiConversation(omi("o-db", 1000, 1010, { text: ["全文"] }), at(1020)).id!;
  setKeep(b, true);
  discard("o-db", 1000, 1010);
  assert.ok(getConversation(b), "残す印の会話");
  // 3) 下書きを丸ごと取り込んだ(下書きの文は Omi の全文と同じ話なので消してある)
  draft("dc", [2000]);
  const c = receiveOmiConversation(omi("o-dc", 2000, 2010, { text: ["全文"] }), at(2020)).id!;
  discard("o-dc", 2000, 2010);
  assert.ok(getConversation(c), "下書きを取り込んだ会話");
  // 4) 下書きの一部の文を移した(Omi の全文は無い)
  const dd = draft("dd", [3000, 3030, 3060, 3090, 3120, 3150, 3180, 3210]);
  const d = receiveOmiConversation({ id: "o-dd", started_at: iso(3000), finished_at: iso(3000), structured: { title: "t" } }, at(3300)).id!;
  assert.equal(conv(dd).state, "closed", "下書きは続く");
  discard("o-dd", 3000, 3000);
  assert.deepEqual(texts(conv(d)), ["dd03000", "dd03030", "dd03060"], "移した文は消さない");
  // 5) 手の付いていない Omi の全文だけの会話は消す
  const e = receiveOmiConversation(omi("o-de", 4000, 4010, { text: ["全文"] }), at(4020)).id!;
  discard("o-de", 4000, 4010);
  assert.equal(getConversation(e), null);
  assert.equal(getVoiceDb().all(sql`SELECT * FROM voice_omi_summaries WHERE omi_id IN ('o-da', 'o-db', 'o-dc', 'o-dd', 'o-de')`).length, 0, "Omi の要約は全部消す");
});

// ---- A: 段階と、聞き取りAIに回す物 ----

test("段階: 下書きは話している途中→Omi の会話を待つ→(届かなければ)要約待ち。Omi の会話はすぐ要約待ち。全文の無い会話は回さない", () => {
  reset();
  const d = draft("s", [0]);
  assert.equal(conv(d, at(10)).stage, "live");
  assert.equal(conv(d, at(GAP_SEC + 1)).stage, "waitingOmi");
  assert.equal(pendingCount(at(GAP_SEC + 1)), 0);
  assert.equal(conv(d, at(DRAFT_WAIT_SEC + 1)).stage, "pending", "Omi の会話が届かなければ、下書きの文で要約する");
  assert.equal(pendingCount(at(DRAFT_WAIT_SEC + 1)), 1);
  const o = receiveOmiConversation(omi("o-s", 5000, 5060, { text: ["全文"] }), at(5100)).id!;
  assert.equal(conv(o, at(5101)).stage, "pending");
  const noText = receiveOmiConversation({ id: "o-n", started_at: iso(9000), finished_at: iso(9060), structured: { title: "要約だけ" } }, at(9100)).id!;
  assert.equal(conv(noText, at(9101)).stage, "noText");
  assert.deepEqual(
    pendingConversations(10, at(9101)).map((c) => c.id),
    [d, o],
    "全文の無い会話は、聞き取りAIに回さない(全文が届いてから)"
  );
  markProcessed(o, { title: "t", summary: "s" }, "ai:claude-code:voice", at(9200));
  assert.equal(conv(o, at(9201)).stage, "processed");
  assert.throws(() => markProcessed(o, { title: "t", summary: "s" }, "ai:claude-code:voice"), /もう要約/);
});

test("取り込んだ下書きは要約できない。取り込んだ先を案内する", () => {
  reset();
  const d = draft("u", [0]);
  const r = receiveOmiConversation(omi("o-u", 0, 10, { text: ["全文"] }), at(100)).id!;
  assert.throws(() => markProcessed(d, { title: "t", summary: "s" }, "ai:claude-code:voice", at(200)), new RegExp(`id ${r}`));
  assert.equal(setKeep(d, true), null, "取り込んだ下書きに残す印は付けない");
});

test("並び: 録った時刻の新しい順。本体に録りためて後で届いた会話は、録った日に並ぶ。新着は届いた時刻で数える", () => {
  reset();
  const today = draft("t", [86_400]);
  // 前の日に録って、今日届いた会話
  const late = receiveOmiConversation(omi("o-late", 3600, 3700, { text: ["前の日の会話"] }), at(86_500)).id!;
  assert.deepEqual(listConversations(10, at(86_600)).map((c) => c.id), [today, late]);
  // 新着: 人間が今日の会話の後に見た。その後に届いた前の日の会話も、新着に数える
  const db = getVoiceDb();
  db.run(sql`UPDATE voice_conversations SET created_at = ${new Date(Date.now() - 60_000).toISOString()} WHERE id = ${today}`);
  db.run(sql`UPDATE voice_conversations SET created_at = ${new Date(Date.now() + 60_000).toISOString()} WHERE id = ${late}`);
  markSeen("voice", new Date());
  assert.equal(navNews(new Date()).voice, 1);
  // 取り込んだ下書きは数えない
  db.run(sql`UPDATE voice_conversations SET created_at = ${new Date(Date.now() + 60_000).toISOString()}, state = 'merged' WHERE id = ${today}`);
  assert.equal(navNews(new Date()).voice, 1);
});

test("消す: Omi の会話を消すと、取り込んだ下書きも消え、Omi から作り直さない", () => {
  reset();
  const d = draft("x", [0]);
  const r = receiveOmiConversation({ id: "o-x", started_at: iso(0), finished_at: iso(10), structured: { title: "t" } }, at(100)).id!;
  assert.ok(deleteConversation(r));
  assert.equal(getConversation(d), null, "取り込んだ下書き(殻)も消す");
  assert.equal(getVoiceDb().all(sql`SELECT * FROM voice_segments`).length, 0, "移した文も消す");
  assert.equal(receiveOmiConversation(omi("o-x", 0, 10, { text: ["全文"] }), at(200)).reason, "deleted");
});

test("読む: 話し手の名前と本人の声。送りの書き方(speaker_name・speakerId)と開発者API の書き方(speaker_id・participants)の両方", () => {
  const c = parseOmiConversation(
    {
      id: "o-sp",
      started_at: iso(0),
      transcript_segments: [
        { text: "名前つき", speaker_name: "田中さん", speaker_id: 2 },
        { text: "番号だけ", speakerId: 1 },
        { text: "本人", speaker_id: 0 },
        { text: "  ", speaker_id: 0 },
        { text: "直接の印", is_user: true },
      ],
      participants: [{ speaker_id: 0, is_user: true }, { speaker_id: 2, is_user: false }],
    },
    at(0)
  );
  assert.ok(!("error" in c));
  assert.deepEqual(
    c.segments.map((s) => [s.text, s.speaker, s.isUser]),
    [
      ["名前つき", "田中さん", false],
      ["番号だけ", "SPEAKER_01", false],
      ["本人", "SPEAKER_00", true],
      ["直接の印", null, true],
    ]
  );
  assert.deepEqual(parseOmiConversation({ structured: {} }, at(0)), { error: "会話の id がありません" });
});

// ---- A: 前の作りからの直し ----

test("直し: 前の作りの Omi の要約を、Omi の会話の1件に直す。下書きの文を移し、要約とタスクを引き継ぐ。1回だけ", () => {
  reset();
  const db = getVoiceDb();
  const addSummary = (omiId: string, from: number, to: number) =>
    db.run(sql`INSERT INTO voice_omi_summaries (omi_id, started_at, finished_at, title, overview, action_items, events, apps, received_at)
      VALUES (${omiId}, ${iso(from)}, ${iso(to)}, ${`題 ${omiId}`}, ${"要約"}, '[]', '[]', '[]', ${iso(to + 100)})`);
  // 1) 要約済みの下書きと重なる要約 2) 要約待ちの下書きと重なる要約 3) 下書きの無い「Omi の要約だけ」
  const done = draft("L", [0, 30]);
  markProcessed(done, { title: "前の題", summary: "前の要約", task_ids: ["task-L"] }, "ai:claude-code:voice", at(300));
  addSummary("legacy-1", 0, 30);
  const waiting = draft("W", [5000, 5030]);
  addSummary("legacy-2", 5000, 5030);
  addSummary("legacy-3", 9000, 9060);
  db.run(sql`DELETE FROM voice_meta WHERE key = 'migrated_1131'`);

  assert.equal(migrateLegacyOmi(db, at(20_000)), 3);
  const one = byOmi("legacy-1")!;
  assert.deepEqual(texts(one), ["L00000", "L00030"], "下書きの文を移す");
  assert.equal(one.state, "processed");
  assert.deepEqual(one.taskIds, ["task-L"]);
  assert.equal(one.summary, "前の要約");
  assert.equal(conv(done).state, "merged");
  const two = byOmi("legacy-2")!;
  assert.equal(two.state, "closed", "要約待ちの下書きだけから出来た会話は、要約待ちのまま");
  assert.equal(conv(waiting).mergedInto, two.id);
  const three = byOmi("legacy-3")!;
  assert.equal(three.state, "processed", "「Omi の要約だけ」だった会話は、今も聞き取りAIに回さない");
  assert.equal(three.processedBy, "system:omi-only");
  assert.equal(three.chars, 0);
  assert.equal(three.omi[0].title, "題 legacy-3");
  assert.equal(three.startedAt, iso(9000));
  assert.equal(migrateLegacyOmi(db, at(30_000)), 0, "2回目は何もしない");
});

// ---- B: 開発者API の鍵 ----

test("鍵: omi_dev_ で始まる物だけ入れる。MCP の鍵は断る。鍵の文字は返さない", () => {
  reset();
  assert.throws(() => setOmiKey(""), /貼って/);
  assert.throws(() => setOmiKey("omi_mcp_abcdefghij"), /MCP の鍵/);
  assert.throws(() => setOmiKey("sk-abcdefghijklmn"), /omi_dev_/);
  assert.throws(() => setOmiKey("omi_dev_short"), /omi_dev_/);
  assert.throws(() => setOmiKey("omi_dev_abc def ghi"), /omi_dev_/);
  const info = setOmiKey(`  ${KEY}  `, at(0));
  assert.deepEqual(info, { set: true, setAt: iso(0) });
  assert.ok(!JSON.stringify(info).includes(KEY));
  assert.deepEqual(clearOmiKey(), { set: false, setAt: null });
});

/** 偽の Omi。list は一覧、detail は id ごとの全文つきの会話(無ければ 404) */
function fakeOmi(o: { list?: unknown[]; detail?: Record<string, unknown>; status?: number; headers?: Record<string, string>; search?: unknown }) {
  const calls: { url: string; auth: string | null }[] = [];
  setOmiFetchForTest(async (url, init) => {
    calls.push({ url, auth: new Headers(init?.headers).get("authorization") });
    if (o.status) return new Response(JSON.stringify({ detail: "x" }), { status: o.status, headers: o.headers });
    const u = new URL(url);
    if (u.pathname.endsWith("/user/conversations")) return Response.json(o.list ?? []);
    if (u.pathname.endsWith("/user/conversations/search")) return Response.json(o.search ?? { conversations: [] });
    const id = decodeURIComponent(u.pathname.split("/").pop()!);
    const d = o.detail?.[id];
    return d ? Response.json(d) : new Response(JSON.stringify({ detail: "Not found" }), { status: 404 });
  });
  return calls;
}

test("取り込み: 鍵が無ければ何もしない。直近2日の会話を問い合わせ、届いていない会話は全文つきで取る", async () => {
  reset();
  assert.deepEqual(await syncOmi({ now: at(0) }), { listed: 0, fetched: 0, backfilled: 0, skipped: "nokey" });
  setOmiKey(KEY, at(0));
  // 届いていない会話(o-new)と、送りで届いた会話(o-have。全文あり)
  receiveOmiConversation(omi("o-have", 100, 160, { text: ["届いていた全文"] }), at(200));
  const calls = fakeOmi({
    list: [{ ...omi("o-new", 300, 360), structured: { title: "取りこぼした会話", overview: "要約" } }, omi("o-have", 100, 160)],
    detail: { "o-new": omi("o-new", 300, 360, { text: ["取ってきた全文"], title: "取りこぼした会話" }) },
  });
  const r = await syncOmi({ now: at(1000) });
  assert.deepEqual(r, { listed: 2, fetched: 1, backfilled: 0 });
  assert.deepEqual(texts(byOmi("o-new")!), ["取ってきた全文"]);
  assert.equal(byOmi("o-new")!.stage, "pending", "取ってきた会話も、聞き取りAIに回す");
  assert.ok(calls.every((c) => c.auth === `Bearer ${KEY}`), "鍵は Authorization で送る");
  const list = new URL(calls[0].url);
  assert.equal(list.searchParams.get("start_date"), new Date(at(1000).getTime() - 48 * 3_600_000).toISOString().replace("Z", "+00:00"));
  assert.ok(calls[1].url.includes("/user/conversations/o-new?include_transcript=true"));
  assert.equal(calls.length, 2, "全文のある会話は、取りに行かない");
  const st = omiSyncStatus();
  assert.equal(st.lastOkAt, iso(1000));
  assert.equal(st.error, null);
  assert.ok(!JSON.stringify(st).includes(KEY), "記録に鍵を書かない");
});

test("取り込み: 毎時は50分、手で押すのは10分あける。全文を取るのは1回に決まった数まで。足りない分は次の回", async () => {
  reset();
  setOmiKey(KEY, at(0));
  const ids = Array.from({ length: TRANSCRIPT_BUDGET + 3 }, (_, i) => `o-b${i}`);
  const calls = fakeOmi({
    list: ids.map((id, i) => omi(id, i * 1000, i * 1000 + 60)),
    detail: Object.fromEntries(ids.map((id, i) => [id, omi(id, i * 1000, i * 1000 + 60, { text: [`全文 ${id}`] })])),
  });
  const first = await syncOmi({ now: at(100_000) });
  assert.equal(first.fetched, TRANSCRIPT_BUDGET);
  assert.equal((await syncOmi({ now: at(100_000 + (SYNC_EVERY_MIN - 1) * 60) })).skipped, "recent");
  assert.equal((await syncOmi({ now: at(100_000 + (MANUAL_EVERY_MIN - 1) * 60), manual: true })).skipped, "recent");
  const n = calls.length;
  const manual = await syncOmi({ now: at(100_000 + MANUAL_EVERY_MIN * 60), manual: true });
  assert.equal(manual.fetched, 3, "残りを取る");
  assert.ok(calls.length > n);
  assert.equal(listConversations(100, at(200_000)).filter((c) => c.omiText).length, ids.length);
});

test("取り込み: 余った分で、前から全文の無い Omi の会話を埋める。Omi に無い会話は、もう取りに行かない", async () => {
  reset();
  setOmiKey(KEY, at(0));
  receiveOmiConversation({ id: "o-old1", started_at: iso(0), finished_at: iso(60), structured: { title: "前の要約だけ" } }, at(100));
  receiveOmiConversation({ id: "o-old2", started_at: iso(1000), finished_at: iso(1060), structured: { title: "Omi で消した" } }, at(1100));
  receiveOmiConversation({ id: "o-old3", started_at: iso(2000), finished_at: iso(2060), structured: { title: "全文の無い会話" } }, at(2100));
  const calls = fakeOmi({ list: [], detail: { "o-old1": omi("o-old1", 0, 60, { text: ["埋めた全文"] }), "o-old3": omi("o-old3", 2000, 2060) } });
  const r = await syncOmi({ now: at(10 * 86_400) });
  assert.equal(r.backfilled, 3);
  assert.equal(getVoiceDb().get<{ omi_text: number }>(sql`SELECT omi_text FROM voice_conversations WHERE omi_id = 'o-old3'`)!.omi_text, -1, "Omi にも全文が無い");
  assert.deepEqual(texts(byOmi("o-old1")!), ["埋めた全文"]);
  assert.equal(getVoiceDb().get<{ omi_text: number }>(sql`SELECT omi_text FROM voice_conversations WHERE omi_id = 'o-old2'`)!.omi_text, -1);
  const n = calls.length;
  await syncOmi({ now: at(11 * 86_400) });
  assert.ok(!calls.slice(n).some((c) => c.url.includes("o-old2") || c.url.includes("o-old3")), "404 だった会話・全文の無い会話は取りに行かない");
});

test("取り込み: 人間が消した会話は取り込まない", async () => {
  reset();
  setOmiKey(KEY, at(0));
  const id = receiveOmiConversation(omi("o-del", 0, 60, { text: ["全文"] }), at(100)).id!;
  deleteConversation(id);
  fakeOmi({ list: [omi("o-del", 0, 60)], detail: { "o-del": omi("o-del", 0, 60, { text: ["全文"] }) } });
  const r = await syncOmi({ now: at(1000) });
  assert.equal(r.fetched, 0);
  assert.equal(byOmi("o-del"), null);
});

test("取り込み: 鍵を断られたら記録して止める。回数の決まりに当たったら、Omi が言う時刻まで休む", async () => {
  reset();
  setOmiKey(KEY, at(0));
  fakeOmi({ status: 401 });
  const r = await syncOmi({ now: at(1000) });
  assert.match(r.error!, /鍵を断りました/);
  assert.equal(omiSyncStatus().errorAt, iso(1000));
  assert.equal(omiSyncStatus().lastOkAt, null);
  fakeOmi({ status: 429, headers: { "retry-after": "1800" } });
  const limited = await syncOmi({ now: at(1000 + SYNC_EVERY_MIN * 60) });
  assert.match(limited.error!, /回数/);
  const until = at(1000 + SYNC_EVERY_MIN * 60 + 1800).toISOString();
  assert.equal(omiSyncStatus().retryAfter, until);
  assert.equal((await syncOmi({ now: new Date(Date.parse(until) - 1000), manual: true })).skipped, "ratelimited");
  setOmiFetchForTest(async () => {
    throw new Error("network down " + KEY);
  });
  const down = await syncOmi({ now: new Date(Date.parse(until) + 1000), manual: true });
  assert.equal(down.error, "Omi につながりませんでした", "エラーの文に鍵や中の文を入れない");
  setOmiKey(KEY, at(0));
  assert.deepEqual([omiSyncStatus().error, omiSyncStatus().lastRunAt, omiSyncStatus().retryAfter], [null, null, null], "鍵を入れ直したら、前の記録を消す(すぐ取り込める)");
});

test("知らせる: 鍵があり、止まってから6時間たったら、朝のまとめに1行足す", async () => {
  reset();
  assert.equal(omiSyncStaleLine(at(0)), null, "鍵が無ければ知らせない");
  setOmiKey(KEY, at(0));
  fakeOmi({ list: [] });
  await syncOmi({ now: at(0) });
  fakeOmi({ status: 500 });
  await syncOmi({ now: at(3600) });
  assert.equal(omiSyncStaleLine(at(5 * 3600)), null, "うまくいってから6時間たつまでは知らせない");
  assert.match(omiSyncStaleLine(at(6 * 3600 + 1))!, /Omi からの会話の取り込みが止まっています: Omi が答えませんでした\(500\)/);
  fakeOmi({ list: [] });
  await syncOmi({ now: at(7 * 3600) });
  assert.equal(omiSyncStaleLine(at(7 * 3600 + 1)), null, "直ったら知らせない");
  assert.equal(omiSyncStaleLine(at(20 * 3600)), null, "直った後は、何時間たっても知らせない");
});

test("毎時の仕事: cron の仕事が、Omi からの取り込みも呼ぶ", async () => {
  reset();
  setOmiKey(KEY, at(0));
  const calls = fakeOmi({ list: [] });
  const r = await runReminderJob();
  assert.deepEqual(r.omi, { listed: 0, fetched: 0, backfilled: 0 });
  assert.equal(calls.length, 1);
});

// ---- 意味で探す ----

test("意味で探す: Omi の並び順で返す。こちらにある会話はこちらの会話で、無い会話は題名だけ。消した会話は出さない", async () => {
  reset();
  await assert.rejects(() => searchOmi("歯医者"), /鍵が入っていません/);
  setOmiKey(KEY, at(0));
  await assert.rejects(() => searchOmi("  "), /探す言葉/);
  const here = receiveOmiConversation(omi("o-here", 0, 60, { text: ["全文"], title: "クリニックの予約" }), at(100)).id!;
  const del = receiveOmiConversation(omi("o-gone", 200, 260, { text: ["全文"] }), at(300)).id!;
  deleteConversation(del);
  const calls = fakeOmi({
    search: {
      conversations: [omi("o-remote", 5000, 5060, { title: "まだ届いていない" }), omi("o-here", 0, 60), omi("o-gone", 200, 260), { bad: true }],
      message: "一部の会話は、まだ探せる形になっていません",
    },
  });
  const { results, message } = await searchOmi("歯医者", at(9000));
  assert.deepEqual(
    results.map((r) => [r.omiId, r.conversation?.id ?? null, r.remote?.title ?? null]),
    [
      ["o-remote", null, "まだ届いていない"],
      ["o-here", here, null],
    ]
  );
  assert.equal(results[1].conversation!.segments, undefined, "全文は付けない");
  assert.equal(message, "一部の会話は、まだ探せる形になっていません");
  assert.equal(new URL(calls[0].url).searchParams.get("query"), "歯医者");
  fakeOmi({ status: 429, headers: { "retry-after": "60" } });
  await assert.rejects(() => searchOmi("歯医者", at(9100)), /回数/);
  assert.equal(omiSyncStatus().retryAfter, at(9160).toISOString(), "取り込みも休む");
});

// ---- 口 ----

const human = { origin: "http://localhost", cookie: `${SESSION_COOKIE}=${issueSession()}` };
const asAi = () => {
  process.env.API_TOKEN = "vc-1131";
  return { authorization: "Bearer vc-1131", "x-actor-id": "claude-code:voice" };
};
const req = (url: string, headers: Record<string, string>, method = "GET", body?: unknown) =>
  new NextRequest(`http://localhost${url}`, { method, headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

test("口: 設定・取り込み・意味で探すは人間だけ。鍵の文字は返さない。入れたらすぐ取り込む", async () => {
  reset();
  try {
    const ai = asAi();
    assert.equal((await settingsGet(req("/api/voice/settings", ai))).status, 403);
    assert.equal((await settingsPut(req("/api/voice/settings", ai, "PUT", { omiKey: KEY }))).status, 403);
    assert.equal((await syncRoute(req("/api/voice/sync", ai, "POST"))).status, 403);
    assert.equal((await searchRoute(req("/api/voice/search?q=x", ai))).status, 403);
  } finally {
    delete process.env.API_TOKEN;
  }
  assert.equal(omiKeyInfo().set, false);
  assert.equal((await settingsPut(req("/api/voice/settings", human, "PUT", {}))).status, 400);
  assert.equal((await settingsPut(req("/api/voice/settings", human, "PUT", { omiKey: "omi_mcp_abcdefghij" }))).status, 400);
  assert.equal((await searchRoute(req("/api/voice/search?q=x", human))).status, 400, "鍵が無ければ探せない");
  const calls = fakeOmi({ list: [] });
  const put = await settingsPut(req("/api/voice/settings", human, "PUT", { omiKey: KEY }));
  assert.equal(put.status, 200);
  const putBody = await put.text();
  assert.ok(!putBody.includes(KEY));
  assert.equal(JSON.parse(putBody).omi.key.set, true);
  assert.equal(calls.length, 1, "入れたらすぐ1回取り込む");
  const got = await (await settingsGet(req("/api/voice/settings", human))).text();
  assert.ok(!got.includes(KEY), "画面にも鍵の文字を返さない");
  assert.equal(JSON.parse(got).omi.sync.lastOkAt !== null, true);
  const sync = await (await syncRoute(req("/api/voice/sync", human, "POST"))).json();
  assert.equal(sync.result.skipped, "recent", "10分以内は Omi に問い合わせない");
  fakeOmi({ status: 503 });
  assert.equal((await searchRoute(req("/api/voice/search?q=x", human))).status, 502);
  fakeOmi({ search: { conversations: [] } });
  const ok = await searchRoute(req("/api/voice/search?q=x", human));
  assert.deepEqual(await ok.json(), { results: [], message: null, tasks: {} });
  const cleared = await settingsPut(req("/api/voice/settings", human, "PUT", { omiKey: null }));
  assert.equal((await cleared.json()).omi.key.set, false);
});

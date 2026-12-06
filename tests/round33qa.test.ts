/**
 * 33回目のレビュー(QA)の壊し方を検出するテスト。
 * 32回目の後に足した物(#1131・#1138・#1122 の A・B・C・#1061・#1092・#1018・#1021・#1023・#1058・#1111・#1123)の、
 * 今のテストが素通りしそうな境目を固定する(QA が書き、33回目で取り込んだ)
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { createTask, addComment, followDueToSchedule } from "../lib/tasks";
import { getVoiceDb } from "../lib/voice/db";
import { deleteConversation, getConversation, receiveOmiConversation, receiveSegments, setKeep } from "../lib/voice/store";
import { ABSORB_BEFORE_SEC, parseOmiConversation } from "../lib/voice/omiConversation";
import { omiKeyInfo, setOmiFetchForTest, setOmiKey, syncOmi, clearOmiKey } from "../lib/voice/omiApi";
import { cleanResumeNote, PROMPT_AFTER_MS, RESUME_NOTE_MAX, shouldPromptNote } from "../lib/resumeNoteRules";
import { resumeNoteCandidates, setResumeNote } from "../lib/resumeNote";
import { SHOW_MS, shouldShow, welcomeCard } from "../lib/welcomeBack";
import { idleDays } from "../lib/planNow";
import { stuckSteps, waitingOnOf, type PlanStep } from "../lib/plans";
import { aiRunActorError, parseAiRun } from "../lib/aiRun";
import { isSentComment } from "../components/continueReport";
import { mergeForm } from "../components/formMerge";
import { cleanRelation, relationOf } from "../lib/items/model";
import { movedStart, resizedEnd } from "../lib/blockResize";
import { aiFamilyRoot, setAiAlias } from "../lib/aliases";
import { setAside, clearAside } from "../lib/aside";

const AI = "ai:claude-code:r33qa";
const T0 = new Date("2031-06-01T01:00:00Z");
const at = (sec: number) => new Date(T0.getTime() + sec * 1000);
const iso = (sec: number) => at(sec).toISOString();

const resetVoice = () => {
  const db = getVoiceDb();
  for (const t of ["voice_segments", "voice_conversations", "voice_omi_summaries", "voice_omi_deleted", "voice_deleted_spans"]) db.run(sql.raw(`DELETE FROM ${t}`));
  db.run(sql`DELETE FROM voice_meta WHERE key LIKE 'omi_%'`);
  setOmiFetchForTest(null);
};
const draft = (prefix: string, secs: number[]) => {
  let id: number | null = null;
  for (const s of secs) id = receiveSegments({ segments: [{ id: `${prefix}-${s}`, text: `${prefix}${String(s).padStart(5, "0")}`, is_user: true }] }, at(s)).conversationId;
  return id!;
};
const omi = (id: string, fromSec: number, toSec: number, text?: string[]) => ({
  id,
  started_at: iso(fromSec),
  finished_at: iso(toSec),
  ...(text ? { transcript_segments: text.map((t, i) => ({ text: t, is_user: true, start: i, end: i + 1 })) } : {}),
  structured: { title: `題 ${id}`, overview: `要約 ${id}` },
});

// ---- #1131 聞き取り ----

test("#1131 取り込む: 前の幅のちょうど端(始まりの15秒前)に届いた文は取り込む", () => {
  resetVoice();
  const d = draft("p", [1000 - ABSORB_BEFORE_SEC]);
  receiveOmiConversation(omi("o-edge", 1000, 1100, ["全文"]), at(2000));
  assert.equal(getConversation(d, at(100_000))!.state, "merged", "15秒前ちょうどは幅の内");
});

test("#1131 読む: 始まりと終わりが逆でも並べ直す。会話の始まりから1日以上の文の時刻は、会話の始まりにする", () => {
  const c = parseOmiConversation(
    { id: "o-rev", started_at: iso(500), finished_at: iso(100), transcript_segments: [{ text: "あ", start: 90_000 }] },
    at(1000)
  );
  assert.ok(!("error" in c));
  if ("error" in c) return;
  assert.equal(c.startedAt, iso(100));
  assert.equal(c.finishedAt, iso(500));
  resetVoice();
  const r = receiveOmiConversation(
    { id: "o-late", started_at: iso(0), finished_at: iso(60), transcript_segments: [{ text: "遠い文", start: 86_400 }], structured: { title: "t" } },
    at(100)
  );
  const seg = getConversation(r.id!, at(100))!.segments![0];
  assert.equal(seg.receivedAt, iso(0), "86400秒ちょうどは読めない時刻として始まりにする");
});

test("#1131 Omi が捨てた会話: 人間が「残す」にした会話は消さない", () => {
  resetVoice();
  const r = receiveOmiConversation(omi("o-keep", 0, 60, ["全文"]), at(100));
  setKeep(r.id!, true);
  receiveOmiConversation({ ...omi("o-keep", 0, 60), discarded: true }, at(200));
  assert.ok(getConversation(r.id!, at(300)), "残す印の会話は、Omi が捨てても残す");
});

test("#1131 鍵: 前後の空白は落として入れる。omi_dev_ の後ろは8字から", () => {
  resetVoice();
  setOmiKey("  omi_dev_abcdefgh  ", new Date());
  assert.equal(omiKeyInfo().set, true);
  assert.throws(() => setOmiKey("omi_dev_abcdefg", new Date()), /omi_dev_/);
  clearOmiKey();
});

test("#1131 取り込み: 直近48時間に Omi が作った会話を問い合わせる", async () => {
  resetVoice();
  setOmiKey("omi_dev_r33qa_key_000", at(0));
  const urls: string[] = [];
  setOmiFetchForTest(async (url) => {
    urls.push(url);
    return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
  });
  const now = at(100_000);
  await syncOmi({ now });
  const list = urls.find((u) => u.includes("/user/conversations?"));
  assert.ok(list, "一覧を問い合わせる");
  const since = decodeURIComponent(/start_date=([^&]+)/.exec(list!)![1]);
  assert.equal(Date.parse(since), now.getTime() - 48 * 3_600_000);
  resetVoice();
});

// ---- #1122 の B しおり ----

test("#1122 B しおりの文: 80字ちょうどは通す。CR だけの改行も断る", () => {
  assert.deepEqual(cleanResumeNote("あ".repeat(RESUME_NOTE_MAX)), { note: "あ".repeat(RESUME_NOTE_MAX) });
  assert.ok("error" in cleanResumeNote("一行目\r二行目"));
  assert.ok("error" in cleanResumeNote(123));
});

test("#1122 B 閉じる時に聞く: 20秒ちょうどで聞く。開いた時刻ちょうどに書いたしおりがあれば聞かない", () => {
  const base = { status: "doing", assigneeType: "human", openedAtMs: 1_000_000, noteAt: null, skippedToday: false };
  assert.equal(shouldPromptNote({ ...base, nowMs: 1_000_000 + PROMPT_AFTER_MS }), true);
  assert.equal(shouldPromptNote({ ...base, nowMs: 1_000_000 + PROMPT_AFTER_MS, noteAt: new Date(1_000_000).toISOString() }), false);
});

test("#1122 B しおりを書く: 人間は自分のしおりを書き直せる。AI は人間のしおりを空で消せない", () => {
  const t = createTask({ title: "R33QA しおり", assigneeType: "human" } as never, "human");
  setResumeNote(t.id, "最初のしおり", "human");
  assert.equal(setResumeNote(t.id, "書き直したしおり", "human")!.resumeNote, "書き直したしおり");
  assert.throws(() => setResumeNote(t.id, "", AI), /人間が書いたしおり/);
});

test("#1122 B 候補: ちょうど3日前に触ったタスクは候補。人間のしおりは古くても候補にしない", () => {
  const now = new Date("2031-07-10T00:00:00Z");
  const since = new Date(now.getTime() - 3 * 86_400_000).toISOString();
  const db = getDb();
  const mk = (title: string) => {
    const t = createTask({ title, assigneeType: "human", project: "r33qa", status: "todo" } as never, "human");
    addComment(t.id, "途中まで", "human");
    return t.id;
  };
  const edge = mk("R33QA ちょうど3日");
  const human = mk("R33QA 人間のしおり");
  db.run(sql`UPDATE tasks SET updated_at = ${since} WHERE id = ${edge}`);
  db.run(sql`UPDATE tasks SET updated_at = ${since}, resume_note = '人間の', resume_note_by = 'human', resume_note_at = '2031-01-01T00:00:00.000Z' WHERE id = ${human}`);
  const ids = resumeNoteCandidates("r33qa", now).map((c) => c.id);
  assert.ok(ids.includes(edge), "ちょうど3日前は候補");
  assert.ok(!ids.includes(human), "人間のしおりは、タスクの更新より古くても候補にしない");
});

// ---- #1122 の A おかえり ----

test("#1122 A おかえり: 戻って3時間ちょうどは出す", () => {
  const back = "2031-03-15T09:00:00.000Z";
  const gap = { since: "2031-03-14T09:00:00.000Z", back };
  assert.equal(shouldShow(gap, new Date(Date.parse(back) + SHOW_MS), null), true);
  assert.equal(shouldShow(gap, new Date(Date.parse(back) + SHOW_MS + 1), null), false);
});

test("#1122 A おかえり: 近づいた締切は、今日から3日目まで入れ、4日目は入れない。AI の担当は入れない", () => {
  const db = getDb();
  db.run(sql`DELETE FROM page_views`);
  db.run(sql`DELETE FROM meta WHERE key = 'welcome.dismissedAt'`);
  const now = new Date("2031-08-10T03:00:00Z");
  const today = "2031-08-10";
  db.run(sql`INSERT INTO page_views (at, kind, path, from_path, stay_ms, src, device, app, sid) VALUES (${new Date(now.getTime() - 20 * 3_600_000).toISOString()}, 'view', '/', NULL, NULL, NULL, 'pc', 0, 'r33qa01')`);
  const d3 = createTask({ title: "R33QA 3日目", assigneeType: "human", dueDate: "2031-08-13" } as never, "human");
  const d4 = createTask({ title: "R33QA 4日目", assigneeType: "human", dueDate: "2031-08-14" } as never, "human");
  const ai = createTask({ title: "R33QA AIの締切", assigneeType: "ai", dueDate: "2031-08-11" } as never, "human");
  const card = welcomeCard(now, today);
  assert.ok(card, "20時間あけて開いた");
  const ids = card!.due.map((d) => d.id);
  assert.ok(ids.includes(d3.id), "3日目は入れる");
  assert.ok(!ids.includes(d4.id), "4日目は入れない");
  assert.ok(!ids.includes(ai.id), "AI の担当の締切は入れない");
});

// ---- #1122 の C 計画の現在地 ----

test("#1122 C 最後に動いた: 先の時刻(端末の時計のずれ)でも、負の日数にしない", () => {
  const now = new Date("2031-05-05T12:00:00Z");
  assert.equal(idleDays(new Date(now.getTime() + 3 * 86_400_000).toISOString(), now), 0);
});

test("#1122 C 止まっている所: Archive の段は待ち相手があっても止まっていない。同じ相手の種類は段の順", () => {
  assert.equal(waitingOnOf({ status: "archived", reportedAt: null, waitingFor: "管理会社" }), null);
  const s = (step: number, waitingOn: PlanStep["waitingOn"]) => ({ step, waitingOn }) as PlanStep;
  assert.deepEqual(stuckSteps([s(3, "other"), s(2, "report"), s(1, "other")]).map((x) => x.step), [2, 1, 3]);
});

// ---- #1061 AI のモデルと effort ----

test("#1061 モデルと effort: 日課を写す台帳(system)は送れる。空文字は指定なし。大文字の名前は断る", () => {
  assert.equal(aiRunActorError({ aiModel: "opus" }, "system"), null);
  assert.ok(aiRunActorError({ aiModel: "opus" }, AI));
  assert.deepEqual(parseAiRun({ aiModel: "", aiEffort: "" }), { aiModel: null, aiEffort: null });
  assert.ok(parseAiRun({ aiModel: "Opus" }).error);
});

// ---- #1021 締切が予定日に付いて動く ----

test("#1021 予定日が締切と同じ日なら、締切は動かさない", () => {
  const patch: { scheduledDate?: string; dueDate?: string } = { scheduledDate: "2031-04-10" };
  assert.equal(followDueToSchedule(patch, { dueDate: "2031-04-10", status: "todo" }, "human"), false);
  assert.equal(patch.dueDate, undefined);
});

// ---- #1058 続けて依頼する ----

test("#1058 送った文の確かめ: 続けての依頼は「🔙 差し戻し: 本文」で届いた事にする", () => {
  assert.equal(isSentComment("🔙 差し戻し: もう少し調べて", "もう少し調べて"), true);
  assert.equal(isSentComment("💬 回答: はい", "はい"), true);
  assert.equal(isSentComment("別の文", "もう少し調べて"), false);
});

// ---- #1023 開いている間の変更 ----

test("#1023 書きかけと同じ値に別の所で変わった欄は、重なりとして知らせない", () => {
  const m = mergeForm({ title: "前" }, { title: "新" }, { title: "新" });
  assert.deepEqual(m.conflicts, []);
  assert.deepEqual(m.taken, []);
});

// ---- #1092 関わり方 ----

test("#1092 関わり方: 決まった4つだけ受ける(toString などは断る)。決めていなければ間から読む", () => {
  assert.throws(() => cleanRelation("toString"));
  assert.throws(() => cleanRelation("constructor"));
  assert.equal(cleanRelation(""), null);
  assert.deepEqual(relationOf({ relation: null, intervalDays: null, dates: [] }), null);
  assert.equal(relationOf({ relation: null, intervalDays: 7, dates: [] })!.auto, true);
});

// ---- #1111・#1123 予定の長さと位置 ----

test("#1111・#1123 予定を運ぶ: 終わりが24時を越える所へは置かない。刻みに無い始まりでも15分は残す", () => {
  assert.equal(movedStart({ pointerMin: 23 * 60 + 50, grabMin: 0, duration: 90 }), 22 * 60 + 30);
  assert.equal(resizedEnd({ startMin: 10 * 60 + 7, origEnd: 10 * 60 + 30, dy: -100, pxPerMin: 1 }), 10 * 60 + 22);
});

// ---- #1018 親と子 ----

test("#1018 家族の親: 表にある一番長い名前を親にする(孫は近い親へ)", () => {
  setAiAlias("claude-code:r33", "R33");
  setAiAlias("claude-code:r33-p", "R33P");
  assert.equal(aiFamilyRoot("ai:claude-code:r33-p-w1"), "ai:claude-code:r33-p");
  assert.equal(aiFamilyRoot("ai:claude-code:r33-x"), "ai:claude-code:r33");
});

// ---- #1138 あとで ----

test("#1138 あとで: Archive のタスクもしまえない。AI は戻せない", () => {
  const t = createTask({ title: "R33QA あとで", assigneeType: "ai" } as never, "human");
  getDb().run(sql`UPDATE tasks SET status = 'archived' WHERE id = ${t.id}`);
  assert.throws(() => setAside(t.id, "human"), /終わった/);
  assert.throws(() => clearAside(t.id, AI), /人間だけ/);
});

// 後片付け(ほかのテストに残さない)
test("後片付け", () => {
  resetVoice();
  void deleteConversation;
});

/**
 * 33回目のレビューで直した高の2件。
 * 1. しおり(#1122 の B。達人): AI が書いたしおりが、人間がコメントで先へ進んだ後も残った。
 *    コメントではタスクの更新の時刻が動かず、候補にも戻らない。窓の一番上とおかえりのまとめに、済んだ一手を「次は」と出し続けた。
 *    人間がコメント(回答も含む)・状態の変更・報告への選択でタスクを進めたら、AI のしおりを外す。コメントも「触った」に数える
 * 2. 聞き取り(#1131。QA): 人間が消した下書きが、後で届く Omi の会話の全文ごと戻った。下書きには Omi の id が無いためである。
 *    消した下書きの時刻の幅を残し、重なる Omi の会話は、送り・取り込み・意味で探すのどれでも作らない
 * 会話の中身は、試しに作った物だけを使う。Omi への問い合わせは、偽の fetch で受ける
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { addComment, completeTask, createTask, getTask, reviewTask, updateTask } from "../lib/tasks";
import { resumeNoteCandidates, setResumeNote } from "../lib/resumeNote";
import { getVoiceDb } from "../lib/voice/db";
import { deleteConversation, getConversation, receiveOmiConversation, receiveSegments } from "../lib/voice/store";
import { ABSORB_AFTER_SEC, ABSORB_BEFORE_SEC } from "../lib/voice/omiConversation";
import { searchOmi, setOmiFetchForTest, setOmiKey, syncOmi } from "../lib/voice/omiApi";

// ---- 1. しおり ----

const AI = "ai:claude-code:r33";
const noteOf = (id: string) => {
  const t = getTask(id)!;
  return { note: t.resumeNote, by: t.resumeNoteBy };
};
const withAiNote = (title: string, extra: Record<string, unknown> = {}) => {
  const t = createTask({ title, status: "doing", project: "r33", ...extra }, "human");
  setResumeNote(t.id, "次は2社目に電話する", AI);
  return t;
};

test("しおり: 人間がコメントしたら、AI のしおりを外す。人間のしおりは残す", () => {
  const ai = withAiNote("R33 AI のしおり");
  addComment(ai.id, "2社目にも電話した。次は見積りが来たら比べる", "human");
  assert.deepEqual(noteOf(ai.id), { note: null, by: null }, "済んだ一手を「次は」と出さない");

  const mine = createTask({ title: "R33 人間のしおり", status: "doing" }, "human");
  setResumeNote(mine.id, "自分で書いた次の一手", "human");
  addComment(mine.id, "途中まで進めた", "human");
  assert.deepEqual(noteOf(mine.id), { note: "自分で書いた次の一手", by: "human" }, "人間の言葉は外さない");
});

test("しおり: 人間の状態の変更・報告への選択でも外す。AI のコメントと、題名の書き換えでは外さない", () => {
  const byStatus = withAiNote("R33 状態を変える");
  updateTask(byStatus.id, { status: "waiting" }, "human", { allowWaiting: true });
  assert.equal(noteOf(byStatus.id).note, null, "状態の変更");

  const byAiComment = withAiNote("R33 AI のコメント");
  addComment(byAiComment.id, "見積りの書き方を調べました", AI);
  assert.equal(noteOf(byAiComment.id).note, "次は2社目に電話する", "AI のコメントでは外さない");

  const byTitle = withAiNote("R33 題名を直す");
  updateTask(byTitle.id, { title: "R33 題名を直した" }, "human");
  assert.equal(noteOf(byTitle.id).note, "次は2社目に電話する", "題名の書き換えでは外さない");

  // 報告への選択(review): AI の担当のタスクに AI がしおりを書き、報告したのを人間が選ぶ
  const reported = createTask({ title: "R33 報告を選ぶ", assigneeType: "ai", status: "todo" }, "human");
  updateTask(reported.id, { status: "doing" }, AI);
  setResumeNote(reported.id, "次は表を作る", AI);
  completeTask(reported.id, "何の話か: 表の件です。\nあなたの分は、ありません", AI);
  assert.equal(noteOf(reported.id).note, "次は表を作る", "AI の報告では外さない");
  reviewTask(reported.id, "approve", undefined, "human");
  assert.equal(noteOf(reported.id).note, null, "報告への選択");
});

test("しおり: AI が書く候補は、コメントも「触った」に数える。人間がコメントした翌日は候補にしない", () => {
  const now = new Date();
  const days = (n: number) => new Date(now.getTime() - n * 86_400_000).toISOString();
  const make = (title: string, commentDaysAgo: number, actor: string = "human") => {
    const t = createTask({ title, status: "todo", project: "r33-cand" }, "human");
    addComment(t.id, "途中まで進めた", actor as "human");
    getDb().run(sql`UPDATE tasks SET updated_at = ${days(5)} WHERE id = ${t.id}`);
    getDb().run(sql`UPDATE activity_log SET created_at = ${days(commentDaysAgo)} WHERE task_id = ${t.id}`);
    return t;
  };
  make("R33 4日前のコメント", 4);
  make("R33 昨日のコメント", 1);
  make("R33 昨日の AI のコメント", 1, AI);
  const titles = resumeNoteCandidates("r33-cand", now).map((c) => c.title);
  assert.deepEqual(titles, ["R33 4日前のコメント"]);
});

test("しおり: 人間のコメントで外した後、3日触られなければ、また候補に戻る", () => {
  const now = new Date();
  const old = new Date(now.getTime() - 5 * 86_400_000).toISOString();
  const t = withAiNote("R33 外した後", { status: "todo", project: "r33-back" });
  addComment(t.id, "2社目にも電話した", "human");
  assert.deepEqual(resumeNoteCandidates("r33-back", now).map((c) => c.title), [], "コメントした直後は候補にしない");
  getDb().run(sql`UPDATE tasks SET updated_at = ${old} WHERE id = ${t.id}`);
  getDb().run(sql`UPDATE activity_log SET created_at = ${old} WHERE task_id = ${t.id}`);
  assert.deepEqual(resumeNoteCandidates("r33-back", now).map((c) => c.title), ["R33 外した後"]);
});

// ---- 2. 聞き取り ----

const T0 = new Date("2032-02-01T01:00:00Z");
const at = (sec: number) => new Date(T0.getTime() + sec * 1000);
const iso = (sec: number) => at(sec).toISOString();
const KEY = "omi_dev_test33abcdef";

const reset = () => {
  const db = getVoiceDb();
  for (const t of ["voice_segments", "voice_conversations", "voice_omi_summaries", "voice_omi_deleted", "voice_deleted_spans"]) db.run(sql.raw(`DELETE FROM ${t}`));
  db.run(sql`DELETE FROM voice_meta WHERE key LIKE 'omi_%'`);
  setOmiFetchForTest(null);
};
/** 下書きを作る: sec の時刻に1文ずつ届く */
const draft = (prefix: string, secs: number[]) => {
  let id: number | null = null;
  for (const s of secs) id = receiveSegments({ segments: [{ id: `${prefix}-${s}`, text: `${prefix}の話${s}`, is_user: true }] }, at(s)).conversationId;
  return id!;
};
const omi = (id: string, fromSec: number, toSec: number, o: { text?: string[]; title?: string } = {}) => ({
  id,
  started_at: iso(fromSec),
  finished_at: iso(toSec),
  ...(o.text ? { transcript_segments: o.text.map((t, i) => ({ text: t, is_user: i === 0, start: i, end: i + 1 })) } : {}),
  structured: { title: o.title ?? `題 ${id}`, overview: `要約 ${id}` },
});
const byOmi = (omiId: string) => getVoiceDb().get<{ id: number; title: string | null }>(sql`SELECT id FROM voice_conversations WHERE omi_id = ${omiId}`) ?? null;
function fakeOmi(o: { list?: unknown[]; detail?: Record<string, unknown>; search?: unknown }) {
  const calls: string[] = [];
  setOmiFetchForTest(async (url) => {
    calls.push(url);
    const u = new URL(url);
    if (u.pathname.endsWith("/user/conversations")) return Response.json(o.list ?? []);
    if (u.pathname.endsWith("/user/conversations/search")) return Response.json(o.search ?? { conversations: [] });
    const id = decodeURIComponent(u.pathname.split("/").pop()!);
    const d = o.detail?.[id];
    return d ? Response.json(d) : new Response(JSON.stringify({ detail: "Not found" }), { status: 404 });
  });
  return calls;
}

test("聞き取り: 消した下書きと同じ時刻の Omi の会話は、送りが後で届いても作らない。離れた時刻の会話は作る", () => {
  reset();
  const d = draft("病院", [0, 30, 60]);
  assert.ok(deleteConversation(d));
  const r = receiveOmiConversation(omi("o-same", 0, 60, { text: ["家族の病院の話"] }), at(300));
  assert.equal(r.reason, "deleted");
  assert.equal(byOmi("o-same"), null, "消した話を全文ごと戻さない");
  assert.equal(getVoiceDb().all(sql`SELECT * FROM voice_segments`).length, 0);
  assert.ok(receiveOmiConversation(omi("o-far", 10_000, 10_060, { text: ["別の話"] }), at(10_100)).stored, "離れた時刻の会話は作る");
});

test("聞き取り: 重なりの幅は、下書きを取り込む幅と同じ(前15秒・後60秒)", () => {
  reset();
  deleteConversation(draft("幅", [1000, 1060]));
  // 下書きの最後の文(1060秒)が、Omi の会話の始まりの15秒前まで
  assert.equal(receiveOmiConversation(omi("o-after-in", 1060 + ABSORB_BEFORE_SEC, 1200, { text: ["a"] }), at(2000)).reason, "deleted");
  assert.ok(receiveOmiConversation(omi("o-after-out", 1061 + ABSORB_BEFORE_SEC, 1200, { text: ["b"] }), at(2000)).stored);
  // 下書きの最初の文(1000秒)が、Omi の会話の終わりの60秒後まで
  assert.equal(receiveOmiConversation(omi("o-before-in", 800, 1000 - ABSORB_AFTER_SEC, { text: ["c"] }), at(2000)).reason, "deleted");
  assert.ok(receiveOmiConversation(omi("o-before-out", 800, 999 - ABSORB_AFTER_SEC, { text: ["d"] }), at(2000)).stored);
});

test("聞き取り: 聞き取りに残っている Omi の会話は、隣の下書きを消しても書き直す", () => {
  reset();
  const kept = receiveOmiConversation(omi("o-kept", 0, 60, { text: ["残した話"], title: "前の題" }), at(100)).id!;
  deleteConversation(draft("隣", [90]));
  const again = receiveOmiConversation(omi("o-kept", 0, 60, { text: ["残した話"], title: "新しい題" }), at(200));
  assert.equal(again.id, kept);
  assert.equal(again.reason, undefined);
  assert.ok(getConversation(kept), "残した会話は消さない");
  assert.equal(getVoiceDb().get<{ title: string }>(sql`SELECT title FROM voice_omi_summaries WHERE omi_id = 'o-kept'`)!.title, "新しい題");
});

test("聞き取り: 毎時の取り込みと意味で探すも、消した下書きと同じ時刻の会話を出さない", async () => {
  reset();
  setOmiKey(KEY, at(0));
  deleteConversation(draft("取り込み", [0, 60]));
  fakeOmi({
    list: [omi("o-gone", 0, 60), omi("o-ok", 5000, 5060)],
    detail: { "o-gone": omi("o-gone", 0, 60, { text: ["消した話"] }), "o-ok": omi("o-ok", 5000, 5060, { text: ["残る話"] }) },
  });
  const r = await syncOmi({ now: at(6000) });
  assert.equal(r.fetched, 1, "消した会話の全文は取りに行かない");
  assert.equal(byOmi("o-gone"), null);
  assert.ok(byOmi("o-ok"));
  fakeOmi({ search: { conversations: [omi("o-gone", 0, 60, { title: "消した話の題" }), omi("o-remote", 9000, 9060, { title: "まだ届いていない" })] } });
  const { results } = await searchOmi("話", at(9500));
  assert.deepEqual(results.map((x) => x.omiId), ["o-remote"], "消した話の題名も出さない");
});

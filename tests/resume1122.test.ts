/**
 * #1122 の B: タスクのしおり。人間は「やってる最中は頭の中にあるからいいけど、間が開くと状況忘れちゃう」と書いた。
 * 「次にやる事」の1行をタスクごとに持ち、窓の一番上に出す。作業中のタスクを閉じる時に聞く。
 * 数日触られていない人間のタスクには、AI が書く(lib/resumeNote.ts・lib/resumeNoteRules.ts)
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { addComment, createTask, getTask } from "../lib/tasks";
import { issueSession, SESSION_COOKIE } from "../lib/auth";
import { cleanResumeNote, noteAuthor, PROMPT_AFTER_MS, RESUME_NOTE_MAX, shouldPromptNote } from "../lib/resumeNoteRules";
import { resumeNoteCandidates, resumeNoteCounts, setResumeNote } from "../lib/resumeNote";
import { POST as noteRoute } from "../app/api/tasks/[id]/resume-note/route";

test("しおりの文: 前後の空白を落とす。空は消す。2行以上と、80字を超えるのは断る", () => {
  assert.deepEqual(cleanResumeNote("  次は3社目に電話する "), { note: "次は3社目に電話する" });
  assert.deepEqual(cleanResumeNote("   "), { note: null });
  assert.ok("error" in cleanResumeNote("1行目\n2行目"));
  assert.ok("error" in cleanResumeNote("あ".repeat(RESUME_NOTE_MAX + 1)));
  assert.deepEqual(cleanResumeNote("あ".repeat(RESUME_NOTE_MAX)), { note: "あ".repeat(RESUME_NOTE_MAX) });
  assert.ok("error" in cleanResumeNote(3));
  assert.equal(noteAuthor("human"), "あなた");
  assert.equal(noteAuthor("ai:claude-code:x"), "AI");
});

test("閉じる時に聞くのは: 人間の担当の作業中のタスクを、20秒以上開いて、しおりを書かずに閉じる時。今日飛ばした物は聞かない", () => {
  const base = { status: "doing", assigneeType: "human", openedAtMs: 1_000_000, nowMs: 1_000_000 + PROMPT_AFTER_MS, noteAt: null, skippedToday: false };
  assert.equal(shouldPromptNote(base), true);
  assert.equal(shouldPromptNote({ ...base, nowMs: base.openedAtMs + PROMPT_AFTER_MS - 1 }), false, "ちらっと見ただけ");
  assert.equal(shouldPromptNote({ ...base, status: "todo" }), false, "作業中でない");
  assert.equal(shouldPromptNote({ ...base, status: "done" }), false);
  assert.equal(shouldPromptNote({ ...base, assigneeType: "ai" }), false, "AI の担当");
  assert.equal(shouldPromptNote({ ...base, noteAt: new Date(base.openedAtMs + 5000).toISOString() }), false, "開いている間に書いた");
  assert.equal(shouldPromptNote({ ...base, noteAt: new Date(base.openedAtMs - 5000).toISOString() }), true, "前に書いたしおりは、書き直すか聞く");
  assert.equal(shouldPromptNote({ ...base, skippedToday: true }), false, "今日は飛ばした");
});

test("しおりを書く: 人間も AI も書ける。人間のしおりは AI では書き換えない。書いても更新の時刻は変えない", () => {
  const t = createTask({ title: "RN 書類を書く", status: "doing" }, "human");
  const before = getTask(t.id)!.updatedAt;
  const now = new Date("2031-03-15T01:00:00Z");
  const ai = setResumeNote(t.id, "見積りは2社まで。次は3社目", "ai:claude-code:rn", now)!;
  assert.equal(ai.resumeNote, "見積りは2社まで。次は3社目");
  assert.equal(ai.resumeNoteBy, "ai:claude-code:rn");
  assert.equal(ai.resumeNoteAt, now.toISOString());
  const mine = setResumeNote(t.id, "3社目に電話する", "human")!;
  assert.equal(mine.resumeNoteBy, "human", "人間は AI のしおりを書き換えられる");
  assert.throws(() => setResumeNote(t.id, "別の要約", "ai:claude-code:rn"), /人間が書いたしおり/);
  assert.equal(getTask(t.id)!.updatedAt, before, "しおりで、タスクの更新の時刻を進めない");
  const cleared = setResumeNote(t.id, "", "human")!;
  assert.equal(cleared.resumeNote, null);
  assert.equal(cleared.resumeNoteBy, null);
  assert.equal(setResumeNote("no-such-id", "x", "human"), null);
  assert.throws(() => setResumeNote(t.id, "1行目\n2行目", "human"), /1行/);
});

test("AI が書く候補: 人間の担当・済んでいない・3日以上触られていない・コメントがある・人間のしおりが無い。持ち場ごとに数える", () => {
  const now = new Date();
  const old = new Date(now.getTime() - 5 * 86_400_000).toISOString();
  const recent = new Date(now.getTime() - 1 * 86_400_000).toISOString();
  const make = (title: string, extra: Record<string, unknown> = {}, comment = true) => {
    const t = createTask({ title, status: "todo", project: "rn-proj", ...extra }, "human");
    if (comment) addComment(t.id, "途中まで進めた", "human");
    return t;
  };
  const ok = make("RN 候補");
  const fresh = make("RN 最近触った");
  const noComment = make("RN コメント無し", {}, false);
  const done = make("RN 済んだ", { status: "done" });
  const aiTask = make("RN AI の担当", { assigneeType: "ai" });
  const humanNote = make("RN 人間のしおり");
  const staleAi = make("RN 古い AI のしおり");
  const freshAi = make("RN 新しい AI のしおり");
  const other = make("RN ほかの持ち場", { project: "rn-other" });
  setResumeNote(humanNote.id, "自分で書いた", "human");
  setResumeNote(staleAi.id, "前の要約", "ai:claude-code:rn", new Date(now.getTime() - 9 * 86_400_000));
  setResumeNote(freshAi.id, "新しい要約", "ai:claude-code:rn", new Date(now.getTime() - 2 * 86_400_000));
  // コメントも「触った」に数える(33回目)。古いタスクは、コメントの時刻も古くする
  for (const t of [ok, noComment, done, aiTask, humanNote, staleAi, freshAi, other]) {
    getDb().run(sql`UPDATE tasks SET updated_at = ${old} WHERE id = ${t.id}`);
    getDb().run(sql`UPDATE activity_log SET created_at = ${old} WHERE task_id = ${t.id}`);
  }
  getDb().run(sql`UPDATE tasks SET updated_at = ${recent} WHERE id = ${fresh.id}`);
  getDb().run(sql`UPDATE activity_log SET created_at = ${old} WHERE task_id = ${fresh.id}`);

  const titles = resumeNoteCandidates("rn-proj", now).map((c) => c.title).sort();
  assert.deepEqual(titles, ["RN 候補", "RN 古い AI のしおり"].sort());
  const counts = resumeNoteCounts(now);
  assert.equal(counts["rn-proj"], 2);
  assert.equal(counts["rn-other"], 1, "ほかの持ち場は、数だけ別に出す");
  assert.deepEqual(
    resumeNoteCandidates("rn-other", now).map((c) => c.title),
    ["RN ほかの持ち場"]
  );
});

test("画面から書くのは人間だけ。長すぎると 400", async () => {
  const t = createTask({ title: "RN 画面から書く", status: "doing" }, "human");
  const post = (headers: Record<string, string>, text: string) =>
    noteRoute(new NextRequest(`http://localhost/api/tasks/${t.id}/resume-note`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ text }) }), {
      params: Promise.resolve({ id: t.id }),
    });
  const human = { origin: "http://localhost", cookie: `${SESSION_COOKIE}=${issueSession()}` };
  const res = await post(human, "次は部品を注文する");
  assert.equal(res.status, 200);
  assert.equal((await res.json()).task.resumeNote, "次は部品を注文する");
  assert.equal((await post(human, "あ".repeat(RESUME_NOTE_MAX + 1))).status, 400);
  process.env.API_TOKEN = "rn-1122";
  try {
    assert.equal((await post({ authorization: "Bearer rn-1122", "x-actor-id": "claude-code:rn" }, "AI から")).status, 403, "AI は MCP の set_resume_note で書く");
  } finally {
    delete process.env.API_TOKEN;
  }
});

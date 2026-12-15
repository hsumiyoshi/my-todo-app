/**
 * #1439: AI への返事に、任意の「一言の訳」の欄を足す。
 * 秘書の下書きと違う返事にした時だけ、画面が欄を出す(返事の口が differedDraft を返す)。書いた訳は、あなたの言葉の決まりになり、
 * 秘書と受付(get_mind)が読む。訳のある返事には「決め手は何ですか」の質問を作らない
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { completeTask, createTask, reviewTask, reviewTaskWithDraft, updateTask, ValidationError, type Task } from "../lib/tasks";
import { answerQuestion, askQuestion, type ApiQuestion } from "../lib/questions";
import { draftTargets, getDraft, proposeDrafts } from "../lib/clone/drafts";
import { differed, differedReportDraft } from "../lib/clone/outcome";
import { addDraftReason, DRAFT_REASON_MAX, replyNoteText, REPLY_NOTE_WHY } from "../lib/clone/reason";
import { askDiffs, ASK_DIFF_GRACE_MS, getAsk } from "../lib/clone/asks";
import { getNote, noteLine, promptNotes } from "../lib/clone/store";
import { HUMAN_NOTE_TEXT_MAX, HUMAN_SOURCES, isHumanWords, NOTE_SOURCE_LABEL } from "../lib/clone/chiefRules";
import { rulesLearned } from "../lib/clone/growth";
import { mindText } from "../lib/chat/chief";
import { POST as answerPost } from "../app/api/questions/[id]/answer/route";
import { POST as reviewPost } from "../app/api/review/[id]/route";
import { POST as reasonPost } from "../app/api/clone/drafts/[id]/reason/route";

const BIZ = "claude-code:haruki";
const throwsWith = (fn: () => unknown, re: RegExp) => assert.throws(fn, (e: unknown) => e instanceof ValidationError && re.test(e.message));

function reset() {
  const db = getDb();
  for (const t of ["clone_notes", "clone_drafts", "clone_asks", "clone_runs"]) db.run(sql.raw(`DELETE FROM ${t}`));
  // 前のテストの質問と報告を、下書きを作る物から外す
  db.run(sql`UPDATE tasks SET status = 'archived' WHERE status <> 'archived'`);
}

let n = 0;
function ask(text: string, options: string[]): { task: Task; q: ApiQuestion } {
  const task = createTask({ title: `RS1439 質問 ${++n}`, status: "todo", assigneeType: "ai", assigneeId: BIZ }, "human");
  return { task, q: askQuestion(task.id, text, options, `ai:${BIZ}`) };
}
function report(text: string): Task {
  const task = createTask({ title: `RS1439 報告 ${++n}`, status: "todo", assigneeType: "ai", assigneeId: BIZ }, "human");
  updateTask(task.id, { status: "doing" }, `ai:${BIZ}`);
  return completeTask(task.id, text, `ai:${BIZ}`)!.task;
}
/** 質問の下書き(選択肢の番号)を作り、その番号を返す */
function questionDraft(q: ApiQuestion, option: number): number {
  const o = proposeDrafts([{ target: "question", id: q.id, option, reason: "前に同じ形で決めた" }], draftTargets(), null);
  assert.equal(o.added.length, 1, JSON.stringify(o));
  return o.added[0].id;
}
function reportDraft(t: Task, action: "approve" | "reject" | "withdraw", reject_text?: string): number {
  const o = proposeDrafts([{ target: "report", id: t.seq, action, ...(reject_text ? { reject_text } : {}), reason: "前に同じ形で決めた" }], draftTargets(), null);
  assert.equal(o.added.length, 1, JSON.stringify(o));
  return o.added[0].id;
}
const reasonOf = (id: number) => getDb().get<{ human_reason: string | null; reason_note_id: number | null }>(sql`SELECT human_reason, reason_note_id FROM clone_drafts WHERE id = ${id}`)!;
/** 返事から10分たった事にする(訳を書く間は、質問の材料にしない) */
const settle = (id: number) => getDb().run(sql`UPDATE clone_drafts SET resolved_at = ${new Date(Date.now() - ASK_DIFF_GRACE_MS - 60_000).toISOString()} WHERE id = ${id}`);

const req = (url: string, init: { method?: string; body?: unknown; ai?: boolean; raw?: string } = {}) =>
  new NextRequest(`http://localhost${url}`, {
    method: init.method ?? "POST",
    headers: { "content-type": "application/json", ...(init.ai ? { authorization: "Bearer sk-1439", "x-actor-id": "claude-code:c1439" } : {}) },
    ...(init.raw !== undefined ? { body: init.raw } : init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
const params = (id: string | number) => ({ params: Promise.resolve({ id: String(id) }) });

test("出どころ reply: あなたの言葉に数え、名前は「返事に添えた訳」", () => {
  assert.ok(HUMAN_SOURCES.includes("reply"));
  assert.equal(isHumanWords("reply"), true);
  for (const s of ["chat", "answer", "judgment"]) assert.equal(isHumanWords(s), true, s);
  assert.equal(isHumanWords("clone"), false);
  assert.equal(NOTE_SOURCE_LABEL.reply, "返事に添えた訳");
  assert.equal(differed("edited"), true);
  assert.equal(differed("other"), true);
  for (const s of ["used", "pending", "expired", "answered"] as const) assert.equal(differed(s), false, s);
});

test("質問: 案と違う答えの時だけ differedDraft を返す(案どおり・下書きの無い質問は返さない)", async () => {
  reset();
  // 案どおり(この答えで送る)
  const a = ask("並びはどちらにしますか", ["新しい順", "古い順"]);
  const da = questionDraft(a.q, 1);
  const ra = answerQuestion(a.q.id, "新しい順", "human", { fromDraft: da });
  assert.equal(ra.differedDraft, undefined);
  assert.equal(getDraft(da)!.status, "used");
  // ほかの答え
  const b = ask("並びはどちらにしますか(2)", ["新しい順", "古い順"]);
  const db2 = questionDraft(b.q, 1);
  assert.equal(answerQuestion(b.q.id, "古い順", "human").differedDraft, db2);
  // 直して送った(口から)
  const c = ask("並びはどちらにしますか(3)", ["新しい順", "古い順"]);
  const dc = questionDraft(c.q, 1);
  const res = await answerPost(req(`/api/questions/${c.q.id}/answer`, { body: { answer: "新しい順。ただし来週から", fromDraft: dc } }), params(c.q.id));
  assert.equal(res.status, 200);
  const body = (await res.json()) as { differedDraft?: number };
  assert.equal(body.differedDraft, dc);
  assert.equal(getDraft(dc)!.status, "edited");
  // 下書きの無い質問
  const d = ask("下書きの無い質問", ["A", "B"]);
  const rd = await answerPost(req(`/api/questions/${d.q.id}/answer`, { body: { answer: "A" } }), params(d.q.id));
  assert.equal(((await rd.json()) as { differedDraft?: number }).differedDraft, undefined);
});

test("報告: 完了にする・取り下げるも、案と違えば differedDraft を返す。案どおり・取り消しは返さない", async () => {
  reset();
  // 案は「続けて依頼する」、人間は「完了にする」(置き場を変える所が先に下書きを閉じる)
  const t1 = report("できました");
  const d1 = reportDraft(t1, "reject", "テストを足して");
  const r1 = reviewTaskWithDraft(t1.id, "approve", undefined, "human");
  assert.equal(r1.task?.status, "done");
  assert.equal(r1.differedDraft, d1);
  assert.equal(differedReportDraft(t1.id, t1.reportedAt!), d1);
  // 取り消しは返さない
  assert.equal(reviewTaskWithDraft(t1.id, "undo", undefined, "human").differedDraft, null);
  assert.equal(getDraft(d1)!.status, "pending");
  // 案どおりの「完了にする」(口から)
  const t2 = report("できました(2)");
  const d2 = reportDraft(t2, "approve");
  const res2 = await reviewPost(req(`/api/review/${t2.id}`, { body: { action: "approve", fromDraft: d2 } }), params(t2.id));
  assert.equal(res2.status, 200);
  assert.equal(((await res2.json()) as { differedDraft?: number }).differedDraft, undefined);
  assert.equal(differedReportDraft(t2.id, t2.reportedAt!), null);
  // 案は「完了にする」、人間は「続けて依頼する」(口から)
  const t3 = report("できました(3)");
  const d3 = reportDraft(t3, "approve");
  const res3 = await reviewPost(req(`/api/review/${t3.id}`, { body: { action: "reject", reason: "画面も直して" } }), params(t3.id));
  assert.equal(((await res3.json()) as { differedDraft?: number }).differedDraft, d3);
  // 下書きの無い報告
  const t4 = report("できました(4)");
  assert.equal(reviewTaskWithDraft(t4.id, "withdraw", undefined, "human").differedDraft, null);
  // reviewTask は今までどおりタスクを返す
  const t5 = report("できました(5)");
  assert.equal(reviewTask(t5.id, "approve", undefined, "human")?.status, "done");
});

test("訳を残す: 下書きの行と、あなたの言葉の決まり(出どころ reply)に残る。get_mind と秘書の決まり文に出る", () => {
  reset();
  const a = ask("夕飯の買い物はいつにしますか", ["今日", "明日"]);
  const id = questionDraft(a.q, 1);
  answerQuestion(a.q.id, "明日", "human");
  const out = addDraftReason(id, "  今日は  雨で外に出たくない  ");
  assert.equal(out.reason, "今日は 雨で外に出たくない", "1行にそろえる");
  const row = reasonOf(id);
  assert.deepEqual([row.human_reason, row.reason_note_id], [out.reason, out.noteId]);
  const note = getNote(out.noteId)!;
  assert.deepEqual([note.status, note.source, note.why], ["adopted", "reply", REPLY_NOTE_WHY]);
  assert.ok(note.text.includes("の質問「夕飯の買い物はいつにしますか」"), note.text);
  assert.ok(note.text.includes(`(#${a.task.seq}「`), note.text);
  assert.ok(note.text.includes("秘書の案「今日」ではなく「明日」にした。訳: 今日は 雨で外に出たくない"), note.text);
  assert.ok(noteLine(note).startsWith("【あなたの言葉・返事に添えた訳】"), noteLine(note));
  assert.ok(promptNotes().some((x) => x.id === note.id), "秘書が毎回読む決まりに入る");
  assert.ok(mindText().includes("【あなたの言葉・返事に添えた訳】"), "受付の get_mind に出る");
  const day = new Date(Date.now() - 86_400_000).toISOString();
  assert.equal(rulesLearned(day, new Date(Date.now() + 60_000).toISOString()).human, 1, "育ちの記録で、あなたの言葉に数える");
  // 報告の訳は「の報告」と、選び方の名前で書く
  const t = report("できました");
  const rid = reportDraft(t, "approve");
  reviewTask(t.id, "reject", "画面も直して", "human");
  const rn = getNote(addDraftReason(rid, "画面が崩れていた").noteId)!;
  assert.ok(rn.text.includes("の報告(#"), rn.text);
  assert.ok(rn.text.includes("秘書の案「完了にする」ではなく「続けて依頼する: 画面も直して」にした。訳: 画面が崩れていた"), rn.text);
});

test("訳を残す: 形の決まり(空・長すぎ・秘密・案どおり・2回目・無い番号)", () => {
  reset();
  const a = ask("どちらにしますか", ["A", "B"]);
  const id = questionDraft(a.q, 1);
  answerQuestion(a.q.id, "B", "human");
  throwsWith(() => addDraftReason(id, "   "), /訳を書いてください/);
  throwsWith(() => addDraftReason(id, 12), /訳を書いてください/);
  throwsWith(() => addDraftReason(id, "あ".repeat(DRAFT_REASON_MAX + 1)), new RegExp(`${DRAFT_REASON_MAX}字まで`));
  throwsWith(() => addDraftReason(id, "パスワード: hunter22 だから"), /残せません/);
  assert.equal(reasonOf(id).human_reason, null, "断った時は残さない");
  assert.equal(addDraftReason(id, "あ".repeat(DRAFT_REASON_MAX)).reason.length, DRAFT_REASON_MAX, "上限ちょうどは通す");
  throwsWith(() => addDraftReason(id, "もう一度"), /もう残してあります/);
  // 案どおりの返事には残せない
  const b = ask("どちらにしますか(2)", ["A", "B"]);
  const used = questionDraft(b.q, 1);
  answerQuestion(b.q.id, "A", "human");
  throwsWith(() => addDraftReason(used, "訳"), /違う返事ではありません/);
  // 選ぶ前の下書きにも残せない
  const c = ask("どちらにしますか(3)", ["A", "B"]);
  throwsWith(() => addDraftReason(questionDraft(c.q, 1), "訳"), /違う返事ではありません/);
  throwsWith(() => addDraftReason(999999, "訳"), /見つかりませんでした/);
});

test("決まりの文: 訳は切らずに残し、全体をあなたの言葉の長さに収める", () => {
  const base = {
    target_kind: "question",
    ai: `ai:${BIZ}`,
    draft: JSON.stringify({ answer: "あ".repeat(200), option: null }),
    human_choice: "い".repeat(300),
    seq: 12,
    title: "う".repeat(100),
    qtext: "え".repeat(200),
  };
  // 訳が長くても(口は120字までだが、ここは長さを問わない)、前の文を切って収める
  const reason = "お".repeat(300);
  const t = replyNoteText(base, reason, "事業AI");
  assert.ok(t.length <= HUMAN_NOTE_TEXT_MAX, String(t.length));
  assert.ok(t.endsWith(`訳: ${reason}`), "訳は切らない");
  assert.ok(t.startsWith("事業AIの質問「"), t);
  // 壊れた下書きでも文は作る
  const broken = replyNoteText({ ...base, draft: "{", target_kind: "report", human_choice: null, seq: null, title: null }, "訳", "AI");
  assert.ok(broken.startsWith("AIの報告(#?「」): 秘書の案「」ではなく「」にした。訳: 訳"), broken);
});

test("決め手の質問: 訳のある返事は材料に出さない。返事から10分の内は待つ。訳の前にできた質問は閉じる", () => {
  reset();
  const a = ask("会議はいつにしますか", ["朝", "夕方"]);
  const id = questionDraft(a.q, 1);
  answerQuestion(a.q.id, "夕方", "human");
  assert.ok(!askDiffs().some((d) => d.about === `draft:${id}`), "返事の直後は、訳を書く間なので材料にしない");
  assert.ok(askDiffs(new Date(Date.now() + ASK_DIFF_GRACE_MS + 60_000)).some((d) => d.about === `draft:${id}`), "10分たてば材料にする");
  settle(id);
  assert.ok(askDiffs().some((d) => d.about === `draft:${id}`));
  // 訳の前に質問ができていた
  const now = new Date().toISOString();
  const askId = getDb().get<{ id: number }>(sql`INSERT INTO clone_asks (text, why, status, about, created_at) VALUES ('夕方にした決め手は何ですか', '訳', 'open', ${`draft:${id}`}, ${now}) RETURNING id`)!.id;
  const other = getDb().get<{ id: number }>(sql`INSERT INTO clone_asks (text, why, status, about, created_at) VALUES ('ほかの質問', '訳', 'open', NULL, ${now}) RETURNING id`)!.id;
  const out = addDraftReason(id, "朝は子どもの送りがある");
  assert.equal(out.closedAsks, 1);
  assert.equal(getAsk(askId)!.status, "dismissed");
  assert.equal(getAsk(other)!.status, "open", "ほかの質問は閉じない");
  getDb().run(sql`DELETE FROM clone_asks`);
  assert.ok(!askDiffs().some((d) => d.about === `draft:${id}`), "訳のある返事は、聞いていなくても材料にしない");
  // 訳の無い返事は、今までどおり材料にする
  const b = ask("会議はいつにしますか(2)", ["朝", "夕方"]);
  const id2 = questionDraft(b.q, 1);
  answerQuestion(b.q.id, "夕方", "human");
  settle(id2);
  assert.deepEqual(
    askDiffs().map((d) => d.about),
    [`draft:${id2}`]
  );
});

test("取り消し: 「完了にする」を取り消すと、訳と訳の決まりも外す", () => {
  reset();
  const t = report("できました");
  const id = reportDraft(t, "reject", "テストを足して");
  reviewTask(t.id, "approve", undefined, "human");
  const out = addDraftReason(id, "もう十分だった");
  reviewTask(t.id, "undo", undefined, "human");
  const d = getDraft(id)!;
  assert.equal(d.status, "pending");
  assert.deepEqual(reasonOf(id), { human_reason: null, reason_note_id: null });
  assert.equal(getNote(out.noteId)!.status, "dropped");
  assert.ok(!promptNotes().some((x) => x.id === out.noteId), "外した決まりは読まない");
  // 選び直して違えば、また訳を残せる
  const again = reviewTaskWithDraft(t.id, "withdraw", undefined, "human");
  assert.equal(again.differedDraft, id);
  assert.equal(addDraftReason(id, "やめた").reason, "やめた");
  // 訳の無い取り消しは、ほかの決まりに触れない
  const t2 = report("できました(2)");
  reportDraft(t2, "reject", "x");
  reviewTask(t2.id, "approve", undefined, "human");
  reviewTask(t2.id, "undo", undefined, "human");
  assert.equal(getNote(out.noteId)!.status, "dropped");
  assert.equal(promptNotes().filter((x) => x.source === "reply").length, 1);
});

test("口: 人間だけ。番号・形の違いは400。残すと訳と決まりの番号を返す", async () => {
  reset();
  process.env.API_TOKEN = "sk-1439";
  try {
    const a = ask("どちらにしますか", ["A", "B"]);
    const id = questionDraft(a.q, 1);
    answerQuestion(a.q.id, "B", "human");
    assert.equal((await reasonPost(req(`/api/clone/drafts/${id}/reason`, { body: { reason: "訳" }, ai: true }), params(id))).status, 403);
    assert.equal(reasonOf(id).human_reason, null);
    assert.equal((await reasonPost(req("/api/clone/drafts/x/reason", { body: { reason: "訳" } }), params("x"))).status, 400);
    assert.equal((await reasonPost(req("/api/clone/drafts/0/reason", { body: { reason: "訳" } }), params(0))).status, 400);
    assert.equal((await reasonPost(req(`/api/clone/drafts/${id}/reason`, { raw: "{" }), params(id))).status, 400);
    const bad = await reasonPost(req(`/api/clone/drafts/${id}/reason`, { body: { reason: "" } }), params(id));
    assert.equal(bad.status, 400);
    assert.match(((await bad.json()) as { error: string }).error, /訳を書いてください/);
    const ok = await reasonPost(req(`/api/clone/drafts/${id}/reason`, { body: { reason: "B の方が早い" } }), params(id));
    assert.equal(ok.status, 200);
    const body = (await ok.json()) as { draftId: number; reason: string; noteId: number; closedAsks: number };
    assert.deepEqual([body.draftId, body.reason, body.closedAsks], [id, "B の方が早い", 0]);
    assert.equal(getNote(body.noteId)!.source, "reply");
  } finally {
    delete process.env.API_TOKEN;
  }
});

/**
 * #1261: クローンの段2・段3。AI の質問と報告に、クローンが答えの下書きを付け(段2)、人間が任せた種類の質問にだけ答える(段3)。
 * 人間が決めた事(質問607「おすすめの形で作る」):
 * - 来てから1時間の内に下書きを付ける。「この答えで送る」で人間の答えとして送り、直してからも送れる
 * - 種類(聞いた AI の受付の親 × 質問か報告)ごとに、そのまま使われたかを数える。直近10件のうち9件がそのままなら「任せますか」
 * - 段3は質問だけ。報告の「完了にする」「取り下げる」は人間のまま。種類は人間が1つずつ入れる。自分では入れない
 * - 本番・送る・払う・予約・消す・片付け・取り下げ・自分でやるの話は、アプリが断る(質問の文とすべての選択肢)。選択肢のある質問だけ
 * - クローンの答えは answered_by = clone で、人間の答えと分けて残す。クローンの月の上限は50ドル(受付と合わせた200ドルの中)
 * Claude API は偽のモデル(setCloneModelForTest)で受ける。本物には送らない
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { addComment, completeTask, createTask, deleteTask, humanAwaitsReply, isReportPending, listAnswered, reviewTask, updateTask, getTask, type Task } from "../lib/tasks";
import { answerQuestion, answerQuestionAsClone, answerViaComment, askQuestion, type ApiQuestion } from "../lib/questions";
import { recordUsage } from "../lib/chat/cost";
import { CHAT_MODEL, type ModelCall, type ModelReply } from "../lib/chat/turn";
import { sessionView } from "../lib/aiView";
import { aiFeedColumn } from "../lib/aiFeed";
import { buildBriefing } from "../lib/briefing";
import { listAiChanges } from "../lib/aiChanges";
import { setAside } from "../lib/aside";
import { waitOn } from "../lib/waitOn";
import {
  answerEnabled,
  draftsForTask,
  draftTargets,
  DRAFTS_PER_RUN,
  expireDrafts,
  getDraft,
  kindStats,
  listCloneAnswers,
  offerCount,
  proposeDrafts,
  setKind,
  type Draft,
} from "../lib/clone/drafts";
import { kindEnabled, kindKey, CLONE_ACTOR } from "../lib/clone/outcome";
import { blockedWord, CLONE_BLOCKED, cloneAnswerRefusal } from "../lib/clone/guard";
import { DRAFTS_TOOLS, PROPOSE_DRAFTS, READ_TOOL_NAMES } from "../lib/clone/tools";
import { CLONE_DRAFTS_SYSTEM } from "../lib/clone/prompt";
import {
  DRAFTS_RETRY_MS,
  draftsDue,
  hourlyInFlight,
  kickHourly,
  runHourlyDrafts,
  setCloneModelForTest,
  skipReason,
  startButtonRun,
} from "../lib/clone/run";
import { listRuns } from "../lib/clone/store";
import { cloneState } from "../lib/clone/state";
import { GET as questionsGet } from "../app/api/questions/route";
import { POST as answerPost } from "../app/api/questions/[id]/answer/route";
import { POST as reviewPost } from "../app/api/review/[id]/route";
import { GET as draftsGet } from "../app/api/clone/drafts/route";
import { POST as kindsPost } from "../app/api/clone/kinds/route";
import { POST as runPost } from "../app/api/clone/run/route";
import { GET as countGet } from "../app/api/clone/count/route";
import { GET as feedGet } from "../app/api/ai-feed/route";

const BIZ = "claude-code:haruki";
const DEV = "claude-code:app-dev";
const BIZ_Q = kindKey(`ai:${BIZ}`, "question");
const DEV_Q = kindKey(`ai:${DEV}`, "question");
const BIZ_R = kindKey(`ai:${BIZ}`, "report");

const USAGE = { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
const reply = (content: unknown[], stop = "tool_use"): ModelReply => ({ content, stop_reason: stop, model: CHAT_MODEL, usage: USAGE });
const use = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input });
type Sent = { system: { text: string }[]; tools: { name: string }[]; messages: { role: string; content: { type: string; text?: string }[] }[] };
function fake(handler: (p: Sent, i: number) => ModelReply): { call: ModelCall; sent: Sent[] } {
  const sent: Sent[] = [];
  const call: ModelCall = async (params) => {
    const p = JSON.parse(JSON.stringify(params)) as Sent;
    sent.push(p);
    return handler(p, sent.length - 1);
  };
  return { call, sent };
}
const firstText = (p: Sent) => p.messages[0].content[0].text ?? "";
const WHY = "前に同じ形で決めた(#12 の答え)";

/** 最初の発言の見出しから、渡された物すべてに下書きを作る(選択肢は1番・選択肢の無い質問は「はい」・報告は完了にする) */
function autoItems(first: string) {
  const out: Record<string, unknown>[] = [];
  for (const m of first.matchAll(/### \[(質問 q|報告 #)(\d+)\]([\s\S]*?)(?=\n### |\n\n## )/g)) {
    const id = Number(m[2]);
    if (m[1] === "報告 #") out.push({ target: "report", id, action: "approve", reason: WHY });
    else if (m[3].includes("選択肢はありません")) out.push({ target: "question", id, text: "はい", reason: WHY });
    else out.push({ target: "question", id, option: 1, reason: WHY });
  }
  return out;
}

function reset() {
  const db = getDb();
  for (const t of ["clone_wants", "clone_notes", "clone_runs", "chat_usage", "clone_drafts", "clone_kinds", "clone_answers", "ai_changes", "ai_change_reviews", "push_pending"])
    db.run(sql.raw(`DELETE FROM ${t}`));
  // 前のテストの質問と報告を、下書きを作る物から外す
  db.run(sql`UPDATE tasks SET status = 'archived' WHERE status <> 'archived'`);
  setCloneModelForTest(null);
}

let n = 0;
/** AI の質問。タスクは聞く AI の名指し(作業用の子は受付の親の名指し) */
function ask(text: string, options: string[], ai = BIZ, asker = ai): { task: Task; q: ApiQuestion } {
  const task = createTask({ title: `CL1261b 質問 ${++n}`, status: "todo", assigneeType: "ai", assigneeId: ai }, "human");
  const q = askQuestion(task.id, text, options, `ai:${asker}`);
  return { task, q };
}
/** AI の報告(人間が選ぶ前) */
function report(text: string, ai = BIZ): Task {
  const task = createTask({ title: `CL1261b 報告 ${++n}`, status: "todo", assigneeType: "ai", assigneeId: ai }, "human");
  updateTask(task.id, { status: "doing" }, `ai:${ai}`);
  return completeTask(task.id, text, `ai:${ai}`)!.task;
}
/** 下書きの回(ボタン)を、偽のモデルで1回動かす */
async function draftRun(items: (first: string) => unknown[] = autoItems, now = new Date()) {
  const f = fake((p) => reply([use("d", "propose_drafts", { items: items(firstText(p)) })]));
  setCloneModelForTest(f.call);
  const { done } = startButtonRun(now, "drafts");
  const run = await done;
  setCloneModelForTest(null);
  return { run, sent: f.sent };
}
const pendingDraft = (target: "question" | "report", taskId: string): Draft => {
  const r = getDb().get<{ id: number }>(sql`SELECT id FROM clone_drafts WHERE target_kind = ${target} AND task_id = ${taskId} ORDER BY id DESC LIMIT 1`);
  return getDraft(r!.id)!;
};
const statusOf = (target: "question" | "report", taskId: string) => pendingDraft(target, taskId).status;
const ok = (x: Record<string, unknown>) => ({ reason: WHY, ...x });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const count = (t: string) => getDb().get<{ n: number }>(sql.raw(`SELECT count(*) AS n FROM ${t}`))!.n;

// ---- 表と道具 ----

test("表の形: 下書き・任せる種類・クローンが答えた物の3つの表", () => {
  reset();
  const cols = (t: string) => getDb().all<{ name: string }>(sql.raw(`PRAGMA table_info(${t})`)).map((c) => c.name);
  for (const c of ["id", "target_kind", "target_id", "task_id", "ai", "draft", "reason", "status", "human_choice", "held", "run_id", "created_at", "resolved_at"])
    assert.ok(cols("clone_drafts").includes(c), `clone_drafts.${c}`);
  for (const c of ["kind", "enabled", "enabled_at", "disabled_at", "offered_at", "declined_at"]) assert.ok(cols("clone_kinds").includes(c), `clone_kinds.${c}`);
  for (const c of ["id", "question_id", "task_id", "kind", "option", "reason", "draft_id", "run_id", "at"]) assert.ok(cols("clone_answers").includes(c), `clone_answers.${c}`);
});

test("下書きの回の道具: 読む道具と propose_drafts だけ(書く道具・受付の札の道具は渡さない)。strict の上限に収まる", () => {
  const names = DRAFTS_TOOLS.map((t) => t.name);
  assert.deepEqual(names, [...names].sort());
  for (const nm of ["get_task", "search_tasks", "get_comments", "get_plans", "get_reflections", "propose_drafts"]) assert.ok(names.includes(nm), nm);
  for (const nm of ["propose_task", "propose_change", "propose_wants", "propose_notes", "propose_skill"]) assert.ok(!names.includes(nm), nm);
  assert.ok(!READ_TOOL_NAMES.has(PROPOSE_DRAFTS.name));
  const optional = (s: { properties?: Record<string, { items?: unknown }>; required?: string[] }): number =>
    Object.entries(s.properties ?? {}).reduce((acc, [k, v]) => {
      const inner = (v.items as typeof s | undefined) ?? null;
      return acc + ((s.required ?? []).includes(k) ? 0 : 1) + (inner ? optional(inner) : 0);
    }, 0);
  const strict = DRAFTS_TOOLS.filter((t) => (t as { strict?: boolean }).strict);
  assert.ok(strict.length <= 20);
  assert.ok(strict.map((t) => optional((t as unknown as { input_schema: Parameters<typeof optional>[0] }).input_schema)).reduce((a, b) => a + b, 0) <= 24);
  assert.ok(!CLONE_DRAFTS_SYSTEM.includes("haruki"));
});

// ---- 下書きを作る ----

test("下書きを作る物: 下書きの無い AI の質問と報告だけ。古い順に10件まで。次の回で残りを作り、作った物には2つ目を作らない", async () => {
  reset();
  assert.equal(DRAFTS_PER_RUN, 10);
  const qs = Array.from({ length: 11 }, (_, i) => ask(`質問の文 ${i}`, i === 0 ? [] : ["A する", "B する"]));
  await sleep(2);
  const rep = report("直しました。画面も確かめました");
  const t1 = draftTargets();
  assert.deepEqual(
    t1.map((t) => t.taskId),
    qs.slice(0, 10).map((x) => x.task.id),
    "古い順に10件"
  );
  const { run, sent } = await draftRun();
  assert.equal(run.status, "ok", run.error ?? "");
  assert.equal(sent[0].system[0].text, CLONE_DRAFTS_SYSTEM);
  assert.deepEqual(
    sent[0].tools.map((t) => t.name),
    DRAFTS_TOOLS.map((t) => t.name)
  );
  const first = firstText(sent[0]);
  assert.match(first, /^【アプリ】今は .* です。人間が「下書きを作る」を押した回です。/);
  assert.ok(first.includes(`### [質問 q${qs[1].q.id}] 事業AI の質問`), first.slice(0, 400));
  assert.ok(first.includes("1. A する\n2. B する"));
  assert.ok(first.includes("(選択肢はありません。text に答えを書く)"));
  assert.ok(!first.includes(`[報告 #${rep.seq}]`), "11件目からは次の回");
  assert.match(run.summary ?? "", /^下書きを10件作りました。/);
  // 残り2件(質問1件と報告1件)
  assert.deepEqual(
    draftTargets().map((t) => [t.target, t.taskId]),
    [
      ["question", qs[10].task.id],
      ["report", rep.id],
    ]
  );
  const r2 = await draftRun();
  assert.match(r2.run.summary ?? "", /^下書きを2件作りました。/);
  assert.ok(firstText(r2.sent[0]).includes(`[報告 #${rep.seq}] 事業AI の報告`));
  assert.ok(firstText(r2.sent[0]).includes("直しました。画面も確かめました"));
  assert.equal(draftTargets().length, 0);
  assert.equal(draftsDue(), false);
  // 下書きの中身: 選択肢の番号と文・選択肢の無い質問の答え・報告の選び方。作った AI の種類
  const d1 = pendingDraft("question", qs[1].task.id);
  assert.deepEqual(d1.body, { answer: "A する", option: 1 });
  assert.equal(d1.ai, `ai:${BIZ}`);
  assert.equal(d1.status, "pending");
  assert.equal(d1.runId, run.id);
  assert.deepEqual(pendingDraft("question", qs[0].task.id).body, { answer: "はい", option: null });
  assert.deepEqual(pendingDraft("report", rep.id).body, { action: "approve", rejectText: null });
  // 下書きがあると、下書きの回は何もしない(モデルを呼ばない)
  const f = fake(() => reply([]));
  setCloneModelForTest(f.call);
  const empty = await startButtonRun(new Date(), "drafts").done;
  setCloneModelForTest(null);
  assert.equal(f.sent.length, 0);
  assert.equal(empty.summary, "下書きを作る物はありませんでした。");
});

test("下書きの形を確かめる: この回の物だけ・選択肢の番号・長さ・お金の額・報告の選び方・2つ目・閉じた物。1回に10件まで", () => {
  reset();
  const a = ask("どちらにしますか", ["A する", "B する"]);
  const b = ask("どう進めますか", []);
  const c = ask("先に答えが付く質問", ["はい", "いいえ"]);
  const r = report("報告の文");
  const targets = draftTargets();
  // 渡した後に、人間が先に答えた
  answerQuestion(c.q.id, "はい", "human");
  const o = proposeDrafts(
    [
      ok({ target: "question", id: a.q.id, option: 2 }),
      ok({ target: "question", id: a.q.id, option: 1 }),
      ok({ target: "question", id: 999999, option: 1 }),
      ok({ target: "question", id: a.q.id, option: 3 }),
      ok({ target: "question", id: b.q.id, option: 1 }),
      ok({ target: "question", id: b.q.id, text: "あ".repeat(201) }),
      ok({ target: "question", id: b.q.id, text: "3,000円で買う" }),
      ok({ target: "question", id: c.q.id, option: 1 }),
      "文字だけ",
      null,
    ],
    targets,
    null
  );
  assert.deepEqual(
    o.added.map((d) => (d.body as { answer: string }).answer),
    ["B する"]
  );
  assert.deepEqual([o.invalid, o.duplicate, o.closed], [7, 1, 1]);
  const o2 = proposeDrafts(
    [
      ok({ target: "report", id: r.seq, action: "reject" }),
      ok({ target: "report", id: r.seq, action: "approve", reject_text: "x" }),
      ok({ target: "report", id: r.seq, action: "done" }),
      ok({ target: "report", id: r.seq, option: 1, action: "approve" }),
      ok({ target: "question", id: b.q.id, text: "はい", action: "approve" }),
      { target: "question", id: b.q.id, text: "はい", reason: "い".repeat(121) },
      { target: "question", id: b.q.id, text: "はい", reason: "家計の 12,000 円" },
      ok({ target: "report", id: r.seq, action: "reject", reject_text: "毎月5万円で頼む" }),
      ok({ target: "question", id: b.q.id, text: "  はい、\n進めて  " }),
      ok({ target: "report", id: r.seq, action: "reject", reject_text: "テストも足して" }),
      ok({ target: "question", id: a.q.id, option: 1 }),
    ],
    targets,
    null
  );
  assert.deepEqual(
    o2.added.map((d) => d.body),
    [
      { answer: "はい、 進めて", option: null },
      { action: "reject", rejectText: "テストも足して" },
    ]
  );
  // 11件目は、形が合っていても外す。前の回で作った物への2つ目は重なり
  assert.deepEqual([o2.invalid, o2.duplicate, o2.closed], [9, 0, 0]);
  assert.equal(proposeDrafts([ok({ target: "question", id: a.q.id, option: 1 })], targets, null).duplicate, 1);
  // 訳はちょうど120字まで受ける
  const d = ask("訳の長さ", ["はい"]);
  assert.equal(proposeDrafts([{ target: "question", id: d.q.id, option: 1, reason: "う".repeat(120) }], draftTargets(), null).added.length, 1);
});

// ---- 下書きの結果 ----

test("質問の下書きの結果: そのまま・直して送った・ほかの答え・コメント欄の答え・取り下げ(expired)", () => {
  reset();
  const opts = ["A する", "B する"];
  const used = ask("そのまま", opts);
  const edited = ask("直す", opts);
  const other = ask("ほか", opts);
  const viaComment = ask("コメント欄", opts);
  const withdrawn = ask("取り下げ", opts);
  const deleted = ask("消す", opts);
  const wrongFrom = ask("違う下書きの番号", opts);
  proposeDrafts(
    draftTargets().map((t) => ok({ target: "question", id: t.id, option: 1 })),
    draftTargets(),
    null
  );
  answerQuestion(used.q.id, "A する", "human");
  answerQuestion(edited.q.id, "A する。ただし来週", "human", { fromDraft: pendingDraft("question", edited.task.id).id });
  answerQuestion(other.q.id, "B する", "human");
  answerViaComment(viaComment.task.id, "A する", "human");
  answerQuestion(wrongFrom.q.id, "A する。少し違う", "human", { fromDraft: pendingDraft("question", used.task.id).id });
  // AI が自分の質問を取り下げた・タスクを消した → 次に確かめた時に expired
  updateTask(withdrawn.task.id, { status: "todo" }, `ai:${BIZ}`);
  deleteTask(deleted.task.id, "human");
  assert.equal(statusOf("question", withdrawn.task.id), "pending");
  assert.equal(expireDrafts(), 2);
  assert.deepEqual(
    [used, edited, other, viaComment, withdrawn, deleted, wrongFrom].map((x) => statusOf("question", x.task.id)),
    ["used", "edited", "other", "used", "expired", "expired", "other"]
  );
  assert.equal(pendingDraft("question", edited.task.id).humanChoice, "A する。ただし来週");
  assert.ok(pendingDraft("question", used.task.id).resolvedAt);
  // 閉じた下書きは、2回目の答えでは動かさない(答えは1回だけ)
  assert.equal(expireDrafts(), 0);
});

test("報告の下書きの結果: そのまま・直して送った・ほか(自分で続ける)・取り消すと戻る・置き場の選択でも閉じる・消すと expired", () => {
  reset();
  const r1 = report("報告1");
  const r2 = report("報告2");
  const r3 = report("報告3");
  const r4 = report("報告4");
  const r5 = report("報告5");
  const r6 = report("報告6");
  const targets = draftTargets();
  const id = (t: Task) => t.seq;
  proposeDrafts(
    [
      ok({ target: "report", id: id(r1), action: "approve" }),
      ok({ target: "report", id: id(r2), action: "reject", reject_text: "テストを足して" }),
      ok({ target: "report", id: id(r3), action: "approve" }),
      ok({ target: "report", id: id(r4), action: "approve" }),
      ok({ target: "report", id: id(r5), action: "approve" }),
      ok({ target: "report", id: id(r6), action: "withdraw" }),
    ],
    targets,
    null
  );
  reviewTask(r1.id, "approve", undefined, "human", { fromDraft: pendingDraft("report", r1.id).id });
  reviewTask(r2.id, "reject", "テストを足して。画面も", "human", { fromDraft: pendingDraft("report", r2.id).id });
  reviewTask(r3.id, "takeover", undefined, "human");
  // 完了にする → 取り消す → 選ぶ前に戻る → 取り下げる(ほかの答え)
  reviewTask(r4.id, "approve", undefined, "human");
  assert.equal(statusOf("report", r4.id), "used");
  reviewTask(r4.id, "undo", undefined, "human");
  assert.equal(statusOf("report", r4.id), "pending");
  assert.ok(isReportPending(getTask(r4.id)!));
  reviewTask(r4.id, "withdraw", undefined, "human");
  // 置き場の選択(PATCH status=done)でも、報告の選び方として閉じる
  updateTask(r5.id, { status: "done" }, "human");
  deleteTask(r6.id, "human");
  expireDrafts();
  assert.deepEqual(
    [r1, r2, r3, r4, r5, r6].map((t) => statusOf("report", t.id)),
    ["used", "edited", "other", "other", "used", "expired"]
  );
  assert.equal(pendingDraft("report", r2.id).humanChoice, "続けて依頼する: テストを足して。画面も");
  assert.equal(pendingDraft("report", r3.id).humanChoice, "自分で続ける");
  // 続けて依頼した後の報告は、別の報告。新しい下書きを作れる
  updateTask(r2.id, { status: "doing" }, `ai:${BIZ}`);
  completeTask(r2.id, "足しました", `ai:${BIZ}`);
  assert.ok(draftTargets().some((t) => t.taskId === r2.id && t.target === "report"));
});

// ---- 種類ごとの数と「任せますか」 ----

test("種類ごとの数: 作業用の子は受付の親に数える。直近10件のうち9件がそのままなら聞く(8件では聞かない)。報告は聞かない。自分では入れない", async () => {
  reset();
  const opts = ["A する", "B する"];
  // 事業AI: 10件(半分は作業用の子が聞いた)。9件そのまま・1件ほか
  const biz = Array.from({ length: 10 }, (_, i) => ask(`事業AI の質問 ${i}`, opts, BIZ, i % 2 ? `${BIZ}-work` : BIZ));
  // 開発AI: 10件。8件そのまま
  const dev = Array.from({ length: 10 }, (_, i) => ask(`開発AI の質問 ${i}`, opts, DEV));
  const reps = Array.from({ length: 10 }, (_, i) => report(`報告 ${i}`));
  const all = draftTargets(100);
  for (let i = 0; i < all.length; i += 10) {
    const part = all.slice(i, i + 10);
    proposeDrafts(
      part.map((t) => (t.target === "report" ? ok({ target: "report", id: t.id, action: "approve" }) : ok({ target: "question", id: t.id, option: 1 }))),
      part,
      null
    );
  }
  biz.forEach((x, i) => answerQuestion(x.q.id, i === 0 ? "B する" : "A する", "human"));
  dev.forEach((x, i) => answerQuestion(x.q.id, i < 2 ? "B する" : "A する", "human"));
  reps.forEach((t) => reviewTask(t.id, "approve", undefined, "human"));
  const stats = kindStats();
  const of = (key: string) => stats.find((k) => k.key === key)!;
  assert.deepEqual(
    [of(BIZ_Q).drafts, of(BIZ_Q).used, of(BIZ_Q).other, of(BIZ_Q).rate, of(BIZ_Q).recent, of(BIZ_Q).offer, of(BIZ_Q).aiLabel],
    [10, 9, 1, 0.9, { judged: 10, used: 9 }, true, "事業AI"]
  );
  assert.deepEqual([of(DEV_Q).used, of(DEV_Q).offer], [8, false]);
  assert.deepEqual([of(BIZ_R).used, of(BIZ_R).rate, of(BIZ_R).offer], [10, 1, false]);
  assert.equal(offerCount(), 1);
  assert.equal(kindEnabled(BIZ_Q), false, "聞くだけで、入れない");
  assert.ok(getDb().get<{ offered_at: string | null }>(sql`SELECT offered_at FROM clone_kinds WHERE kind = ${BIZ_Q}`)?.offered_at);
  // 画面の「クローン(N)」に足す
  assert.equal(cloneState().pending, 1);
  // 「まだ」: 聞くのをやめ、その後の10件でまた数える
  await sleep(3);
  setKind(BIZ_Q, "decline");
  assert.equal(offerCount(), 0);
  await sleep(3);
  const more = Array.from({ length: 10 }, (_, i) => ask(`事業AI の次の質問 ${i}`, opts));
  const t2 = draftTargets();
  proposeDrafts(
    t2.map((t) => ok({ target: "question", id: t.id, option: 1 })),
    t2,
    null
  );
  more.slice(0, 9).forEach((x) => answerQuestion(x.q.id, "A する", "human"));
  assert.equal(offerCount(), 0, "まだ9件");
  answerQuestion(more[9].q.id, "A する", "human");
  assert.equal(offerCount(), 1);
  assert.equal(kindEnabled(BIZ_Q), false);
});

test("任せる種類: 人間が1つずつ入れ・切る。質問の種類で、下書きのある物だけ。報告は入れられない", () => {
  reset();
  assert.throws(() => setKind("bad", "enable"), /種類の名前/);
  assert.throws(() => setKind(BIZ_R, "enable"), /報告は人間が選びます/);
  assert.throws(() => setKind(BIZ_Q, "turn-on"), /action/);
  assert.throws(() => setKind(BIZ_Q, "enable"), /まだ下書きの無い種類/);
  ask("任せる前の質問", ["はい", "いいえ"]);
  proposeDrafts([ok({ target: "question", id: draftTargets()[0].id, option: 1 })], draftTargets(), null);
  const on = setKind(BIZ_Q, "enable");
  assert.deepEqual([on.enabled, kindEnabled(BIZ_Q), kindEnabled(DEV_Q)], [true, true, false]);
  assert.ok(on.enabledAt);
  const off = setKind(BIZ_Q, "disable");
  assert.deepEqual([off.enabled, kindEnabled(BIZ_Q)], [false, false]);
});

// ---- 段3: クローンが答える ----

test("段3: 任せた種類の質問だけに、選択肢から1つ選んで答える(answered_by = clone)。選択肢の無い質問・任せていない種類・報告には何もしない", async () => {
  reset();
  ask("任せる前の質問", ["はい", "いいえ"]);
  proposeDrafts([ok({ target: "question", id: draftTargets()[0].id, option: 1 })], draftTargets(), null);
  setKind(BIZ_Q, "enable");
  const q1 = ask("どちらで進めますか", ["A する", "B する"]);
  const q2 = ask("どう進めますか", []);
  const q3 = ask("開発AI の質問", ["A する", "B する"], DEV);
  const r1 = report("事業AI の報告");
  // 持っていた質問の通知(人間が画面を見ていた間の物)
  const push = (tag: string) =>
    getDb().run(sql`INSERT INTO push_pending (kind, hold, title, body, url, tag, due_at, created_at) VALUES ('question', 'active', 't', 'b', '/', ${tag}, ${new Date().toISOString()}, ${new Date().toISOString()})`);
  push(`question-${q1.q.id}`);
  push(`question-${q3.q.id}`);
  const before = { activity: count("activity_log"), tasks: count("tasks"), questions: count("questions") };
  const { run } = await draftRun();
  assert.equal(run.status, "ok", run.error ?? "");
  assert.match(run.summary ?? "", /下書きを4件作りました。任せた種類の質問に1件答えました。任せた種類でも、答えずに残した質問が1件あります。/);
  // q1: クローンが答えた。答えた人は clone。選択肢の文のまま。タスクは Todo に戻る
  const row = getDb().get<{ answer: string; answered_by: string }>(sql`SELECT answer, answered_by FROM questions WHERE id = ${q1.q.id}`)!;
  assert.deepEqual([row.answer, row.answered_by], ["A する", CLONE_ACTOR]);
  assert.equal(getTask(q1.task.id)!.status, "todo");
  const logs = getDb().all<{ actor: string; action: string; detail: string }>(sql`SELECT actor, action, detail FROM activity_log WHERE task_id = ${q1.task.id} ORDER BY id`);
  const comment = logs.find((l) => l.action === "comment" && l.actor === CLONE_ACTOR)!;
  assert.equal(JSON.parse(comment.detail).kind, "answer");
  assert.match(JSON.parse(comment.detail).text, /^💬 回答\(秘書\): A する\n訳: 前に同じ形で決めた\(#12 の答え\)\n\(質問: どちらで進めますか\)\n\(人間の秘書が、人間の代わりに選びました。人間の答えではありません\)$/);
  assert.ok(logs.some((l) => l.action === "status_change" && l.actor === CLONE_ACTOR && JSON.parse(l.detail).reason === "answer"));
  // 書いたのは答えの道だけ(コメント1つと状態の移動1つ)。タスクと質問は増えない
  assert.equal(count("activity_log") - before.activity, 2);
  assert.equal(count("tasks"), before.tasks);
  assert.equal(count("questions"), before.questions);
  assert.equal(statusOf("question", q1.task.id), "answered");
  // 分けて残す: クローンが答えた物・AI が変えた物
  const ans = listCloneAnswers();
  assert.deepEqual(
    ans.map((a) => [a.taskId, a.option, a.reason, a.kind, a.aiLabel, a.question, a.seq]),
    [[q1.task.id, "A する", WHY, BIZ_Q, "事業AI", "どちらで進めますか", q1.task.seq]]
  );
  const change = listAiChanges().find((c) => c.kind === "clone_answer")!;
  assert.deepEqual([change.actor, change.actorLabel, change.taskId], [CLONE_ACTOR, "秘書", q1.task.id]);
  assert.match(change.text, /の質問に「A する」と答えた$/);
  // 持っていた通知は、答えた質問の分だけ捨てる
  assert.deepEqual(
    getDb().all<{ tag: string }>(sql`SELECT tag FROM push_pending`).map((r) => r.tag),
    [`question-${q3.q.id}`]
  );
  // q2: 選択肢が無いので答えない(訳を残す)。q3: 任せていない種類。r1: 報告には何もしない
  assert.equal(pendingDraft("question", q2.task.id).status, "pending");
  assert.match(pendingDraft("question", q2.task.id).held ?? "", /選択肢の無い質問/);
  assert.deepEqual([pendingDraft("question", q3.task.id).status, pendingDraft("question", q3.task.id).held], ["pending", null]);
  assert.equal(getDb().get<{ answered_at: string | null }>(sql`SELECT answered_at FROM questions WHERE id = ${q2.q.id}`)!.answered_at, null);
  assert.equal(pendingDraft("report", r1.id).status, "pending");
  assert.ok(isReportPending(getTask(r1.id)!));
  assert.equal(getDb().get<{ n: number }>(sql`SELECT count(*) AS n FROM activity_log WHERE task_id = ${r1.id} AND action = 'review'`)!.n, 0);
  // 画面に出す下書き(タスクの窓)
  assert.equal(draftsForTask(r1.id).report?.action, "approve");
  assert.equal(draftsForTask(q2.task.id).questions[String(q2.q.id)].held?.startsWith("選択肢の無い質問"), true);
  assert.deepEqual(draftsForTask(q1.task.id), { report: null, questions: {} });
});

test("段3の答えも、人間の答えを読む所に届く: start_session の answered・AI の画面・get_briefing。受け取りの返事で人間に通知しない", async () => {
  reset();
  ask("任せる前の質問", ["はい", "いいえ"]);
  proposeDrafts([ok({ target: "question", id: draftTargets()[0].id, option: 1 })], draftTargets(), null);
  setKind(BIZ_Q, "enable");
  const q = ask("どちらで進めますか", ["A する", "B する"]);
  addComment(q.task.id, "前に書いた人間のメモ", "human");
  await draftRun();
  const a = listAnswered(q.task.id)[0];
  assert.equal(a.answeredBy, "clone");
  assert.match(a.answer, /^💬 回答\(秘書\): A する/);
  const item = sessionView(`ai:${BIZ}`).buckets.answered.find((v) => v.id === q.task.id)!;
  assert.equal(item.detail?.answeredBy, "clone");
  assert.match(String(item.detail?.answer), /^💬 回答\(秘書\)/);
  const thread = aiFeedColumn(BIZ, "事業AI").threads.find((t) => t.task.id === q.task.id)!;
  const msg = thread.messages.find((m) => m.question?.id === q.q.id)!;
  assert.deepEqual([msg.question!.answer, msg.question!.answeredBy, thread.phase, thread.openQuestionId], ["A する", "clone", "ai", null]);
  assert.match(buildBriefing(q.task.id)!.markdown, /A\(秘書の答え。人間の答えではない\): A する/);
  // 前の人間のメモがあっても、クローンの答えの後の受け取りの返事では、人間に通知しない
  assert.equal(humanAwaitsReply(q.task.id), false);
  // 人間の答えには、印を付けない
  const h = ask("人間が答える", ["A する", "B する"], DEV);
  answerQuestion(h.q.id, "A する", "human");
  assert.equal(listAnswered(h.task.id)[0].answeredBy, undefined);
});

test("段3の最後の確かめ(answerQuestionAsClone): 任せた種類か・選択肢か・答えの済んだ質問か。断っても何も書かない", () => {
  reset();
  const q = ask("どちらで進めますか", ["A する", "B する"]);
  proposeDrafts([ok({ target: "question", id: q.q.id, option: 1 })], draftTargets(), null);
  const rows = () => [count("activity_log"), count("clone_answers")];
  const before = rows();
  assert.throws(() => answerQuestionAsClone(q.q.id, "A する", WHY, () => 1), /任せていない種類/);
  setKind(BIZ_Q, "enable");
  assert.throws(() => answerQuestionAsClone(q.q.id, "C する", WHY, () => 1), /選択肢に無い答え/);
  assert.throws(() => answerQuestionAsClone(999999, "A する", WHY, () => 1), /not found/);
  assert.deepEqual(rows(), before);
  // within が失敗したら、答えも書かない(同じ書き込みの中)
  assert.throws(() =>
    answerQuestionAsClone(q.q.id, "A する", WHY, () => {
      throw new Error("記録に失敗");
    })
  );
  assert.equal(getDb().get<{ answered_at: string | null }>(sql`SELECT answered_at FROM questions WHERE id = ${q.q.id}`)!.answered_at, null);
  const r = answerQuestionAsClone(q.q.id, "A する", WHY, () => "ok");
  assert.deepEqual([r.question.answeredBy, r.record], [CLONE_ACTOR, "ok"]);
  assert.throws(() => answerQuestionAsClone(q.q.id, "B する", WHY, () => 1), /回答済み/);
});

// ---- 守り ----

test("守り: 断る言葉は、質問の文にあっても選択肢にあっても断る(全角と半角・大文字と小文字は見ない)", () => {
  const ok2 = { text: "どちらの色にしますか", options: ["青にする", "赤にする"] };
  assert.equal(cloneAnswerRefusal(ok2, "青にする"), null);
  for (const g of CLONE_BLOCKED) {
    for (const w of g.words) {
      const inText = cloneAnswerRefusal({ text: `${w}の件です。どうしますか`, options: ["はい", "いいえ"] }, "はい");
      assert.ok(inText?.includes(`「${w}」`), `文の ${w}: ${inText}`);
      const inOption = cloneAnswerRefusal({ text: "どうしますか", options: ["はい", `${w}で進める`] }, "はい");
      assert.ok(inOption?.includes(`「${w}」`), `選択肢の ${w}: ${inOption}`);
    }
  }
  // 人間が挙げた言葉は、どれも入っている
  const words = CLONE_BLOCKED.flatMap((g) => g.words);
  for (const w of ["本番", "反映", "デプロイ", "送る", "送信", "メール", "投稿", "払う", "支払", "購入", "課金", "買う", "予約", "消す", "削除", "archive", "片付", "取り下", "自分でやる"])
    assert.ok(words.includes(w), w);
  assert.equal(blockedWord("ＤＥＰＬＯＹの準備")?.word, "deploy");
  assert.equal(blockedWord("Archive する")?.word, "archive");
  assert.equal(blockedWord("ﾒｰﾙで知らせる")?.word, "メール");
  assert.equal(blockedWord("昨日の続きを進める"), null);
  // 本番に出す許可の質問(#1062)には、いつも答えない
  assert.match(cloneAnswerRefusal({ text: "v300 を出してよいですか", options: ["本番に出す", "まだ出さない"] }, "まだ出さない") ?? "", /本番/);
  // 選択肢の無い質問・選択肢に無い答え・書いて答える選択肢
  assert.match(cloneAnswerRefusal({ text: "どうしますか", options: [] }, "はい") ?? "", /選択肢の無い質問/);
  assert.match(cloneAnswerRefusal(ok2, "緑にする") ?? "", /選択肢に無い答え/);
  assert.match(cloneAnswerRefusal({ text: "どこに置きますか", options: ["棚に置く", "別の置き場所を書いて答える"] }, "別の置き場所を書いて答える") ?? "", /書いて答える/);
});

test("守り(回の中): 任せた種類でも、断る言葉・待ちにした物・「あとで」の物には答えず、下書きのまま訳を残す", async () => {
  reset();
  ask("任せる前の質問", ["はい", "いいえ"]);
  proposeDrafts([ok({ target: "question", id: draftTargets()[0].id, option: 1 })], draftTargets(), null);
  setKind(BIZ_Q, "enable");
  const deploy = ask("v300 を出してよいですか", ["本番に出す", "まだ出さない"]);
  const mail = ask("どうしますか", ["先方にメールする", "待つ"]);
  const waiting = ask("書類が来たら決めます", ["A する", "B する"]);
  const aside = ask("あとで決めます", ["A する", "B する"]);
  waitOn(waiting.task.id, { title: "CL1261b 書類が届く" }, "human");
  setAside(aside.task.id, "human");
  // 選択肢の2番(待つ)を選んでも、選択肢の「メール」で断る
  const { run } = await draftRun((first) => autoItems(first).map((x) => (x.id === mail.q.id ? { ...x, option: 2 } : x)));
  assert.match(run.summary ?? "", /答えずに残した質問が4件/);
  const held = (x: { task: Task }) => pendingDraft("question", x.task.id).held ?? "";
  assert.match(held(deploy), /「本番」/);
  assert.match(held(mail), /「メール」/);
  assert.match(held(waiting), /待ちにする/);
  assert.match(held(aside), /あとで/);
  assert.equal(count("clone_answers"), 0);
  for (const x of [deploy, mail, waiting, aside])
    assert.equal(getDb().get<{ answered_at: string | null }>(sql`SELECT answered_at FROM questions WHERE id = ${x.q.id}`)!.answered_at, null);
  // 任せていない時と同じく、下書きは人間に残る
  for (const x of [deploy, mail, waiting, aside]) assert.equal(statusOf("question", x.task.id), "pending");
});

// ---- 費用 ----

test("費用: クローンだけの月の上限(50ドル)と、受付と合わせた上限(200ドル)のどちらに近くても、下書きの回を止める", async () => {
  reset();
  const at = new Date().toISOString();
  const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  setCloneModelForTest(fake(() => reply([])).call);
  ask("止まる前の質問", ["はい"]);
  // クローン 44.99 ドル: 見込み5ドルを足しても50ドルちょうど以下なので動かせる
  recordUsage({ at, conversationId: null, model: CHAT_MODEL, tokens: zero, usd: 44.99, source: "clone" });
  assert.equal(skipReason(), null);
  recordUsage({ at, conversationId: null, model: CHAT_MODEL, tokens: zero, usd: 0.02, source: "clone" });
  assert.match(skipReason() ?? "", /窓の外の回の今月の上限\(50ドル\)/);
  const { run } = startButtonRun(new Date(), "drafts");
  assert.deepEqual([run.kind, run.trigger, run.status], ["drafts", "button", "skipped"]);
  assert.equal(cloneState().spend.stopped, true);
  assert.equal(cloneState().spend.cloneCap, 50);
  // 毎時の回: 止めた記録は24時間に1つだけ
  const h1 = await runHourlyDrafts();
  const h2 = await runHourlyDrafts();
  assert.deepEqual([h1.map((r) => [r.kind, r.trigger, r.status]), h2.length], [[["drafts", "hourly", "skipped"]], 0]);
  // 受付と合わせた上限(受付の分だけで近い)
  getDb().run(sql`DELETE FROM chat_usage`);
  assert.equal(skipReason(), null);
  recordUsage({ at, conversationId: 1, model: CHAT_MODEL, tokens: zero, usd: 195.01, source: "chat" });
  assert.match(skipReason() ?? "", /今月の上限\(200ドル\)/);
  assert.equal(startButtonRun(new Date(), "drafts").run.status, "skipped");
  // 上限は CLONE_MONTHLY_CAP_USD で変えられる
  getDb().run(sql`DELETE FROM chat_usage`);
  recordUsage({ at, conversationId: null, model: CHAT_MODEL, tokens: zero, usd: 46, source: "clone" });
  process.env.CLONE_MONTHLY_CAP_USD = "80";
  try {
    assert.equal(skipReason(), null);
  } finally {
    delete process.env.CLONE_MONTHLY_CAP_USD;
  }
  assert.match(skipReason() ?? "", /50ドル/);
  setCloneModelForTest(null);
});

test("任せていない時の下書きの回は、タスク・コメント・質問に何も書かない", async () => {
  reset();
  ask("どちらで進めますか", ["A する", "B する"]);
  ask("どう進めますか", []);
  report("報告の文");
  const tables = ["tasks", "activity_log", "questions", "task_deps", "chat_proposals", "ai_changes"];
  const snap = () => tables.map((t) => getDb().get<{ n: number; h: string }>(sql.raw(`SELECT count(*) AS n FROM ${t}`))!.n);
  const status = () => getDb().all<{ id: string; status: string; updated_at: string }>(sql`SELECT id, status, updated_at FROM tasks ORDER BY id`);
  const before = [snap(), status()];
  const { run } = await draftRun();
  assert.equal(run.status, "ok");
  assert.deepEqual([snap(), status()], before);
  assert.equal(count("clone_drafts"), 3);
});

// ---- 毎時 ----

test("毎時: 下書きの無い物がある時だけ、下書きの回を動かす。失敗の後は6時間あける。テストの中では自分から動かない", async (ctx) => {
  // 昼に止める。17時から後に流すと、先に「今夜の順番」の回(#1759)が動き、下書きの回まで進まない
  ctx.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 11, 2, 12, 0, 0) });
  reset();
  const now = new Date();
  // 週の回は済んだ事にする(下書きの回だけを見る)
  for (const kind of ["review", "wants"])
    getDb().run(sql`INSERT INTO clone_runs (kind, trigger, status, started_at, finished_at) VALUES (${kind}, 'weekly', 'ok', ${now.toISOString()}, ${now.toISOString()})`);
  assert.equal(kickHourly(now, { evenInTests: true }), false, "下書きを作る物が無い");
  ask("毎時の質問", ["はい", "いいえ"]);
  assert.equal(kickHourly(now), false, "テストの中では自分から動かない");
  const f = fake((p) => reply([use("d", "propose_drafts", { items: autoItems(firstText(p)) })]));
  setCloneModelForTest(f.call);
  assert.equal(kickHourly(now, { evenInTests: true }), true);
  await hourlyInFlight();
  assert.deepEqual(
    listRuns(1).map((r) => [r.kind, r.trigger, r.status]),
    [["drafts", "hourly", "ok"]]
  );
  assert.ok(firstText(f.sent[0]).includes("毎時の下書きの回です。"));
  assert.equal(kickHourly(now, { evenInTests: true }), false, "もう下書きがある");
  // 失敗した後は、6時間あける
  ask("失敗する質問", ["はい", "いいえ"]);
  setCloneModelForTest(async () => {
    throw new Error("boom");
  });
  const later = new Date(now.getTime() + 60_000);
  await runHourlyDrafts(later);
  assert.equal(listRuns(1)[0].status, "failed");
  assert.equal(draftsDue(new Date(later.getTime() + DRAFTS_RETRY_MS - 60_000)), false);
  assert.equal(draftsDue(new Date(later.getTime() + DRAFTS_RETRY_MS + 60_000)), true);
  setCloneModelForTest(null);
});

// ---- 人間の口 ----

const req = (url: string, init: { method?: string; body?: unknown; ai?: boolean } = {}) =>
  new NextRequest(`http://localhost${url}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", ...(init.ai ? { authorization: "Bearer sk-1261b", "x-actor-id": "claude-code:c1261b" } : {}) },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });

test("口: 質問の一覧と AI の画面に下書きを添える(人間だけ)。この答えで送る・直して送る・下書きの口・任せる口・数", async () => {
  reset();
  process.env.API_TOKEN = "sk-1261b";
  try {
    const q = ask("どちらで進めますか", ["A する", "B する"]);
    const r = report("報告の文");
    await draftRun();
    const qd = pendingDraft("question", q.task.id);
    const rd = pendingDraft("report", r.id);
    // 質問の一覧: 人間には下書きを添える。AI の鍵には添えない
    const human = (await (await questionsGet(req("/api/questions"))).json()) as { questions: (ApiQuestion & { draft?: { id: number; answer: string; option: number } })[] };
    const mine = human.questions.find((x) => x.id === q.q.id)!;
    assert.deepEqual([mine.draft?.id, mine.draft?.answer, mine.draft?.option], [qd.id, "A する", 1]);
    const ai = (await (await questionsGet(req("/api/questions", { ai: true }))).json()) as { questions: { id: number; draft?: unknown }[] };
    assert.equal(ai.questions.find((x) => x.id === q.q.id)!.draft, undefined);
    // AI の画面: 質問と報告のやりとりに添える
    const feed = (await (await feedGet(req("/api/ai-feed"))).json()) as { columns: { threads: { task: { id: string }; draft?: { id: number } }[] }[] };
    const threads = feed.columns.flatMap((c) => c.threads);
    assert.equal(threads.find((t) => t.task.id === q.task.id)!.draft?.id, qd.id);
    assert.equal(threads.find((t) => t.task.id === r.id)!.draft?.id, rd.id);
    const feedAi = (await (await feedGet(req("/api/ai-feed", { ai: true }))).json()) as { columns: { threads: { draft?: unknown }[] }[] };
    assert.ok(feedAi.columns.flatMap((c) => c.threads).every((t) => t.draft === undefined));
    // タスクの窓の口
    assert.equal((await draftsGet(req(`/api/clone/drafts?task=${r.id}`, { ai: true }))).status, 403);
    const forTask = (await (await draftsGet(req(`/api/clone/drafts?task=${r.id}`))).json()) as { report: { id: number; action: string } };
    assert.deepEqual([forTask.report.id, forTask.report.action], [rd.id, "approve"]);
    assert.equal((await draftsGet(req("/api/clone/drafts"))).status, 400);
    // 直して送る(fromDraft)→ edited。報告の「この答えで送る」→ used
    const ar = await answerPost(req(`/api/questions/${q.q.id}/answer`, { method: "POST", body: { answer: "A する。ただし来週", fromDraft: qd.id } }), { params: Promise.resolve({ id: String(q.q.id) }) });
    assert.equal(ar.status, 200);
    assert.equal(getDraft(qd.id)!.status, "edited");
    const rr = await reviewPost(req(`/api/review/${r.id}`, { method: "POST", body: { action: "approve", fromDraft: rd.id } }), { params: Promise.resolve({ id: r.id }) });
    assert.equal(rr.status, 200);
    assert.equal(getDraft(rd.id)!.status, "used");
    // 任せる口: 人間だけ
    assert.equal((await kindsPost(req("/api/clone/kinds", { method: "POST", body: { kind: BIZ_Q, action: "enable" }, ai: true }))).status, 403);
    assert.equal(kindEnabled(BIZ_Q), false);
    assert.equal((await kindsPost(req("/api/clone/kinds", { method: "POST", body: { kind: BIZ_R, action: "enable" } }))).status, 400);
    const kr = await kindsPost(req("/api/clone/kinds", { method: "POST", body: { kind: BIZ_Q, action: "enable" } }));
    assert.equal(kr.status, 200);
    const kb = (await kr.json()) as { kind: { enabled: boolean }; state: { kinds: { key: string; enabled: boolean }[] } };
    assert.equal(kb.kind.enabled, true);
    assert.equal(kb.state.kinds.find((k) => k.key === BIZ_Q)!.enabled, true);
    // 下書きを作る口: kind は wants か drafts
    assert.equal((await runPost(req("/api/clone/run", { method: "POST", body: { kind: "review" } }))).status, 400);
    assert.equal((await runPost(req("/api/clone/run", { method: "POST", body: { kind: "drafts" }, ai: true }))).status, 403);
    setCloneModelForTest(fake(() => reply([use("d", "propose_drafts", { items: [] })])).call);
    const run = await runPost(req("/api/clone/run", { method: "POST", body: { kind: "drafts" } }));
    assert.equal(run.status, 202);
    for (let i = 0; i < 50 && listRuns(1)[0].status === "running"; i++) await sleep(10);
    setCloneModelForTest(null);
    assert.equal(listRuns(1)[0].kind, "drafts");
    // 「クローン(N)」の数に、「任せますか」を足す(ここでは0)
    assert.deepEqual(await (await countGet(req("/api/clone/count"))).json(), { pending: 0 });
  } finally {
    delete process.env.API_TOKEN;
  }
});

test("段3を、回の外から呼んでも同じ: answerEnabled は任せた種類の、選ぶ前の質問の下書きだけに答える", () => {
  reset();
  const q = ask("どちらで進めますか", ["A する", "B する"]);
  const r = report("報告");
  const o = proposeDrafts(
    [ok({ target: "question", id: q.q.id, option: 2 }), ok({ target: "report", id: r.seq, action: "approve" })],
    draftTargets(),
    null
  );
  assert.deepEqual(answerEnabled(o.added, null), { answered: 0, held: 0 }, "任せていない");
  setKind(BIZ_Q, "enable");
  assert.deepEqual(answerEnabled(o.added.map((d) => getDraft(d.id)!), null), { answered: 1, held: 0 });
  assert.equal(getDb().get<{ answer: string }>(sql`SELECT answer FROM questions WHERE id = ${q.q.id}`)!.answer, "B する");
  assert.ok(isReportPending(getTask(r.id)!));
  // もう答えた下書きには、2回目は答えない
  assert.deepEqual(answerEnabled(o.added.map((d) => getDraft(d.id)!), null), { answered: 0, held: 0 });
});

test("壊し方で見つけた抜け: 人間の名前の質問(前の版の物)・終わったタスクの質問には、下書きも答えも付けない。取り下げ・ほかの選び方を取り消しても下書きは戻る", () => {
  reset();
  // 人間は質問を出せない(lib/questions.ts)。前の版に残った人間の名前の質問を、表を直して作る
  const human = ask("人間の名前の質問", ["A する", "B する"]);
  getDb().run(sql`UPDATE questions SET asked_by = 'human' WHERE id = ${human.q.id}`);
  assert.ok(!draftTargets().some((t) => t.taskId === human.task.id), "人間の名前の質問には下書きを作らない");
  setKind(BIZ_Q, "disable");
  assert.throws(() => answerQuestionAsClone(human.q.id, "A する", WHY, () => 1), /AI の質問ではありません/);
  // 終わったタスクの質問(状態だけが先に動いた物)。任せた種類で、守りも通る質問でも答えない
  const closed = ask("どちらで進めますか", ["A する", "B する"]);
  proposeDrafts([ok({ target: "question", id: closed.q.id, option: 1 })], draftTargets(), null);
  setKind(BIZ_Q, "enable");
  getDb().run(sql`UPDATE tasks SET status = 'done' WHERE id = ${closed.task.id}`);
  assert.throws(() => answerQuestionAsClone(closed.q.id, "A する", WHY, () => 1), /終わったタスクの質問です/);
  assert.equal(getDb().get<{ answered_at: string | null }>(sql`SELECT answered_at FROM questions WHERE id = ${closed.q.id}`)!.answered_at, null);
  // 報告: 下書きと違う選び方(ほか)を取り消すと、下書きは選ぶ前に戻る
  const r = report("直しました");
  proposeDrafts([ok({ target: "report", id: r.seq, action: "approve" })], draftTargets(), null);
  reviewTask(r.id, "withdraw", undefined, "human");
  assert.equal(statusOf("report", r.id), "other");
  reviewTask(r.id, "undo", undefined, "human");
  assert.equal(statusOf("report", r.id), "pending");
});

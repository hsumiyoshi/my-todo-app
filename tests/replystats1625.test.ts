/**
 * #1625 の3つ目の段: AI の報告・質問に、人間がどう返したかを数える。
 * 選択肢の付いた最初の報告を境に、前の14日と後を比べる。返した物の文は返さない。私用のタスクは、AI には数えない
 */
import "./setup";
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { completeTask, createTask, reviewTask, reviewTaskWithDraft, updateTask, type Task } from "../lib/tasks";
import { answerQuestion, askQuestion } from "../lib/questions";
import { parseDecisions, type Decision } from "../lib/reportDecisions";
import { replyFromPicks } from "../lib/reportReply";
import { ASIDE_SLIP_MS, clearAside, setAside } from "../lib/aside";
import { LONG_WAIT_MIN, median, REPLY_DAYS, replyStats, TOPICS_MAX } from "../lib/replyStats";
import { computeStats } from "../lib/stats";
import { GET as statsGet } from "../app/api/stats/route";

process.env.API_TOKEN = "sk-1625c";
const BIZ = "claude-code:haruki";
const REPORT = "## 何の話か\n見出しを2つ作りました。\n\n## あなたの分\n決める事が1つあります。";
const D = (parseDecisions([{ ask: "見出しは、どちらにするか", options: ["短い方", "長い方"] }]) as { decisions: Decision[] }).decisions;
const NOW = new Date("2026-12-22T03:00:00.000Z");
const at = (days: number, min = 0) => new Date(NOW.getTime() + days * 86_400_000 + min * 60_000).toISOString();

beforeEach(() => {
  for (const t of ["activity_log", "questions", "aside_log", "ai_aside", "clone_drafts"]) getDb().run(sql.raw(`DELETE FROM ${t}`));
});
let n = 0;
const task = (title = `RS1625 ${++n}`, project = "company"): Task => {
  const t = createTask({ title, status: "todo", assigneeType: "ai", assigneeId: BIZ, project }, "human");
  getDb().run(sql`DELETE FROM activity_log WHERE task_id = ${t.id}`);
  return t;
};
const log = (t: Task, when: string, actor: string, action: string, detail: unknown) =>
  getDb().run(sql`INSERT INTO activity_log (task_id, actor, action, detail, created_at) VALUES (${t.id}, ${actor}, ${action}, ${JSON.stringify(detail)}, ${when})`);
const reported = (t: Task, when: string, decisions = false) => log(t, when, `ai:${BIZ}`, "comment", { kind: "report", text: "ひみつの報告", ...(decisions ? { decisions: D } : {}) });
const chose = (t: Task, when: string, result: string, more: object = {}) => log(t, when, "human", "review", { result, ...more });
const TAPPED = "1ア\n\n【記号の意味】\n1. 見出しは、どちらにするか → ア「短い方」で進める";
const stats = (includePrivate = true, now = NOW) => replyStats({ includePrivate }, now);
const counts = (w: { reports: number; tapped: number; typed: number; closed: number; other: number; waiting: number }) => [w.reports, w.tapped, w.typed, w.closed, w.other, w.waiting];

test("真ん中の値", () => {
  assert.equal(median([]), null);
  assert.equal(median([5]), 5);
  assert.equal(median([9, 1, 5]), 5);
  assert.equal(median([1, 3, 100, 5]), 4);
});

test("返し方を、押した・打った・完了にする・ほか・まだ、に分ける", () => {
  const a = task(), b = task(), c = task(), d = task(), e = task(), f = task();
  for (const t of [a, b, c, d, e, f]) reported(t, at(-1));
  chose(a, at(-1, 10), "reject", { reason: TAPPED });
  chose(b, at(-1, 20), "reject", { reason: "色を直して" });
  chose(c, at(-1, LONG_WAIT_MIN), "approve");
  chose(d, at(-1, LONG_WAIT_MIN + 1), "withdraw");
  chose(e, at(-1, 300), "takeover");
  const w = stats().now;
  assert.deepEqual(counts(w), [6, 1, 1, 1, 2, 1]);
  assert.equal(w.medianMin, 60);
  assert.equal(w.long, 2, "ちょうど1時間は数えない");
  assert.equal(stats().before, null, "選択肢の付いた報告がまだ無い");
  assert.equal(stats().startedAt, null);
});

test("同じタスクの2つの報告は、別々に数える。取り消した判断と、日課の前の回の判断は数えない", () => {
  const a = task();
  reported(a, at(-2));
  chose(a, at(-2, 5), "reject", { reason: "色を直して" });
  reported(a, at(-1));
  chose(a, at(-1, 2), "approve");
  chose(a, at(-1, 3), "undo", { of: "approve" });
  chose(a, at(-1, 30), "reject", { reason: TAPPED });
  const b = task();
  reported(b, at(-1));
  chose(b, at(-1, 1), "reject", { reason: "前の回の話", carriedFrom: "x" });
  const c = task();
  reported(c, at(-1));
  reported(c, at(-1, 10));
  chose(c, at(-1, 12), "approve");
  const w = stats().now;
  assert.deepEqual(counts(w), [5, 1, 1, 1, 0, 2]);
  assert.equal(w.medianMin, 5, "5分・30分・2分の真ん中");
});

test("人間が選んだ後にもう1度選んでも、初めの返事だけを数える", () => {
  const a = task();
  reported(a, at(-1));
  chose(a, at(-1, 4), "reject", { reason: "色を直して" });
  chose(a, at(-1, 50), "withdraw");
  assert.deepEqual([stats().now.typed, stats().now.other, stats().now.medianMin], [1, 0, 4]);
});

test("選択肢の付いた最初の報告を境に、前の14日と後を分ける", () => {
  const old = task(), first = task(), edge = task(), gone = task();
  reported(gone, at(-5 - REPLY_DAYS, -1));
  reported(edge, at(-5 - REPLY_DAYS));
  reported(old, at(-6));
  chose(old, at(-6, 90), "reject", { reason: "色を直して" });
  reported(first, at(-5), true);
  chose(first, at(-5, 3), "reject", { reason: TAPPED });
  const s = stats();
  assert.equal(s.startedAt, at(-5));
  assert.deepEqual(counts(s.before!), [2, 0, 1, 0, 0, 1], "ちょうど14日前は入り、1分前は入らない");
  assert.deepEqual([s.before!.from, s.before!.to, s.before!.long], [at(-5 - REPLY_DAYS), at(-5), 1]);
  assert.deepEqual(counts(s.now), [1, 1, 0, 0, 0, 0]);
  assert.equal(s.now.from, at(-5));
  // 14日を越えたら、後は直近の14日。境は動かない
  const later = new Date(NOW.getTime() + 20 * 86_400_000);
  const s2 = stats(true, later);
  assert.equal(s2.now.from, new Date(later.getTime() - REPLY_DAYS * 86_400_000).toISOString());
  assert.equal(s2.now.reports, 0);
  assert.equal(s2.before!.reports, 2);
});

test("境をまたいで2回報告したタスクは、報告ごとに前と後へ分ける", () => {
  const a = task(), first = task();
  reported(a, at(-6));
  chose(a, at(-6, 5), "reject", { reason: "色を直して" });
  reported(first, at(-5), true);
  reported(a, at(-4), true);
  chose(a, at(-4, 5), "reject", { reason: TAPPED });
  assert.deepEqual(counts(stats().before!), [1, 0, 1, 0, 0, 0], "後の報告を、前に入れない");
  assert.deepEqual(counts(stats().now), [2, 1, 0, 0, 0, 1]);
});

test("境の後に返した物も、報告が前なら前に数える", () => {
  const old = task(), first = task();
  reported(old, at(-6));
  reported(first, at(-5), true);
  chose(old, at(-4), "approve");
  assert.deepEqual(counts(stats().before!), [1, 0, 0, 1, 0, 0]);
});

test("返す前に秘書の案が付いていた報告を数える", () => {
  const a = task(), b = task(), c = task();
  const draft = (t: Task, when: string) =>
    getDb().run(sql`INSERT INTO clone_drafts (target_kind, target_id, task_id, ai, draft, reason, status, created_at) VALUES ('report', ${when}, ${t.id}, 'ai:x', '{}', '訳', 'pending', ${when})`);
  for (const t of [a, b, c]) reported(t, at(-1));
  draft(a, at(-1, 2));
  chose(a, at(-1, 5), "approve");
  chose(b, at(-1, 5), "approve");
  draft(b, at(-1, 6));
  draft(c, at(-1, 2));
  assert.equal(stats().now.drafted, 2, "返した後に付いた物は数えない。まだ返していない物は数える");
});

test("「あとで」: しまった回数と、押した「あとで」を足す。すぐ戻した物は外す", () => {
  const a = task("【会社のページ】見出し"), b = task();
  reported(a, at(-1), true);
  const t0 = NOW.getTime() - 3_600_000;
  setAside(a.id, "human", t0);
  setAside(a.id, "human", t0 + 600_000);
  clearAside(a.id, "human", t0 + 1_800_000);
  assert.equal(stats().now.later, 2, "後で戻しても、しまった回数は残る");
  setAside(b.id, "human", t0);
  clearAside(b.id, "human", t0 + ASIDE_SLIP_MS - 1);
  assert.equal(stats().now.later, 2, "すぐ戻した物は、押し間違い");
  log(a, at(0, -10), "human", "comment", { kind: "reject", text: "1あとで", picks: [{ later: true }] });
  log(a, at(0, -9), "human", "comment", { kind: "reject", text: "1ア", picks: [{ opt: 0 }] });
  assert.equal(stats().now.later, 3);
  assert.equal(stats().before!.later, null, "前の期間は数えていないので、0 と書かない");
  assert.deepEqual(stats().topics, [{ name: "会社のページ", reports: 1, typed: 0, later: 3, medianMin: null }]);
});

test("話ごと: 題名の頭の【名前】、無ければプロジェクト。打った数と「あとで」の多い順に8つまで", () => {
  const add = (title: string, project: string, typed: number) => {
    for (let i = 0; i < typed; i++) {
      const t = task(title, project);
      reported(t, at(-1));
      chose(t, at(-1, 10), "reject", { reason: "色を直して" });
    }
  };
  add("【展示会】案内", "company", 3);
  add("名前なし", "company", 2);
  const quiet = task("【静かな話】", "company");
  reported(quiet, at(-1));
  chose(quiet, at(-1, 1), "approve");
  assert.deepEqual(
    stats().topics.map((t) => [t.name, t.reports, t.typed, t.medianMin]),
    [["展示会", 3, 3, 10], ["company", 2, 2, 10]],
    "手の止まっていない話は出さない"
  );
  for (let i = 0; i < 10; i++) add(`【話${i}】`, "company", 1);
  assert.equal(stats().topics.length, TOPICS_MAX);
});

test("質問: 人間が答えた物のうち、選択肢から答えた物を数える", () => {
  const ask = (answer: string, options: string[]) => {
    const t = task();
    const q = askQuestion(t.id, "どちらにしますか", options, `ai:${BIZ}`);
    answerQuestion(q.id, answer, "human");
  };
  ask("朝", ["朝", "夕方"]);
  ask("朝\n10時がよい", ["朝", "夕方"]);
  ask("昼", ["朝", "夕方"]);
  ask("好きに", []);
  const open = task();
  askQuestion(open.id, "まだ", ["朝"], `ai:${BIZ}`);
  const w = stats(true, new Date()).now;
  assert.deepEqual([w.answered, w.answeredByOption], [4, 2]);
});

test("私用のタスクは、人間の画面だけで数える。文は、どちらにも返さない", async () => {
  const p = task("【私の話】", "private");
  reported(p, at(-1), true);
  chose(p, at(-1, 10), "reject", { reason: "ひみつの返事" });
  const now = Date.now();
  getDb().run(sql`UPDATE activity_log SET created_at = ${new Date(now - 60_000).toISOString()} WHERE action = 'comment'`);
  getDb().run(sql`UPDATE activity_log SET created_at = ${new Date(now - 30_000).toISOString()} WHERE action = 'review'`);
  setAside(p.id, "human", now - 10_000);
  const q = askQuestion(task("私の質問", "private").id, "どちらにしますか", ["朝"], `ai:${BIZ}`);
  answerQuestion(q.id, "朝", "human");
  const get = async (ai: boolean) =>
    (await (await statsGet(new NextRequest("http://localhost/api/stats", { headers: ai ? { authorization: "Bearer sk-1625c", "x-actor-id": BIZ } : {} }))).json()) as ReturnType<typeof computeStats>;
  const mine = (await get(false)).replies;
  assert.deepEqual([mine.now.reports, mine.now.typed, mine.now.later, mine.now.answered, mine.topics[0].name], [1, 1, 1, 1, "私の話"]);
  const ai = (await get(true)).replies;
  assert.deepEqual([ai.now.reports, ai.now.typed, ai.now.later, ai.now.answered, ai.topics.length], [0, 0, 0, 0, 0]);
  assert.deepEqual(computeStats().replies.now.reports, 0, "何も言わなければ、私用は入れない");
  assert.ok(!JSON.stringify([mine, ai]).includes("ひみつ"));
});

test("本物の道で返した物を、そのまま数える", () => {
  const make = () => {
    const t = createTask({ title: `RS1625 道 ${++n}`, status: "todo", assigneeType: "ai", assigneeId: BIZ }, "human");
    updateTask(t.id, { status: "doing" }, `ai:${BIZ}`);
    return completeTask(t.id, REPORT, `ai:${BIZ}`, { decisions: D })!.task;
  };
  const a = make(), b = make(), c = make(), d = make();
  const r = replyFromPicks(a.id, { picks: [{ opt: 1 }], note: "急がない", reportedAt: a.reportedAt });
  reviewTaskWithDraft(a.id, "reject", r.text, "human", { picks: r.picks });
  reviewTask(b.id, "reject", "見出しを直して", "human");
  reviewTask(c.id, "approve", undefined, "human");
  reviewTask(d.id, "takeover", undefined, "human");
  const s = stats(true, new Date(Date.now() + 1000));
  assert.deepEqual(counts(s.now), [4, 1, 1, 1, 1, 0]);
  assert.ok(s.startedAt);
});

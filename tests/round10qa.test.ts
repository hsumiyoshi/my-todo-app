/**
 * 10回目に QA が考えた壊し方(39個中38個が素通り)を塞ぐテスト。
 * 「出てはいけない物が出ない」だけでなく、設計どおりに許す操作(厳しくなる向きの壊し方)も固定する
 */
import { placeOf } from "../lib/place";
import "./setup";
import { reportWithOpenNext } from "./reports";
import { test } from "node:test";
import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import { getDb } from "../lib/db";
import { activityLog, tasks } from "../lib/schema";
import {
  addComment,
  addNote,
  claimTask,
  completeTask,
  createTask,
  deleteTask,
  findTaskByClientId,
  getTask,
  listAutoApproved,
  listRejectedOpen,
  listUnreviewed,
  releaseStaleAssignments,
  reviewTask,
  updateTask,
  ValidationError,
} from "../lib/tasks";
import { answerQuestion, askQuestion, listOpenQuestions, questionsForTask } from "../lib/questions";
import { sessionView } from "../lib/aiView";
import { parseQuickInput } from "../lib/quickparse";
import { authenticateApi, ANONYMOUS_AI } from "../lib/auth";

const AI1 = "ai:claude-code:alpha";
const AI2 = "ai:claude-code:beta";
const day = (n: number) => new Date(Date.now() + n * 86400_000).toLocaleDateString("sv-SE");
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const today = () => day(0);
const backdate = (id: string, f: Partial<{ updatedAt: string; claimedAt: string; createdAt: string; completedAt: string }>) =>
  getDb().update(tasks).set(f).where(eq(tasks.id, id)).run();
const backdateLogs = (id: string, at: string) =>
  getDb().update(activityLog).set({ createdAt: at }).where(eq(activityLog.taskId, id)).run();
const logsOf = (id: string, action: string) =>
  getDb().select().from(activityLog).where(and(eq(activityLog.taskId, id), eq(activityLog.action, action))).all();
const throwsWith = (fn: () => unknown, re: RegExp) =>
  assert.throws(fn, (e: unknown) => e instanceof ValidationError && re.test(e.message));
const nextOf = (id: string) => getDb().select().from(tasks).all().filter((x) => x.recurFrom === id);
function bucketsOf(id: string, me: string) {
  return Object.entries(sessionView(me).buckets)
    .filter(([, list]) => list.some((t) => t.id === id))
    .map(([k]) => k);
}

test("読み落とし: 人間の指示の後にAIの定型記録があっても知らせる", () => {
  const t = createTask({ title: "定型記録を挟む", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  backdateLogs(t.id, ago(2));
  addComment(t.id, "見出しも直して", "human");
  addNote(t.id, "📅 予定を変えた", AI1);
  assert.equal(completeTask(t.id, "本文を直した", AI1)?.unreadHumanComment, "見出しも直して");
});

test("判断待ちの持ち主は未回答の質問者だけ。回答済みの別AIは数えない", () => {
  const t = createTask({ title: "質問が2回", status: "todo", assigneeType: "ai" }, "human");
  const q = askQuestion(t.id, "先の質問", undefined, AI2);
  answerQuestion(q.id, "はい", "human");
  askQuestion(t.id, "次の質問", undefined, AI1);
  assert.equal(updateTask(t.id, { status: "todo" }, AI1)?.status, "todo");
});

test("許す操作: 完了済みに同じ状態と説明を送る・質問者が他者待ちへ戻す・空の条件に空文字を送る", () => {
  const d = createTask({ title: "完了後の追記", status: "todo", assigneeType: "ai" }, "human");
  updateTask(d.id, { status: "doing" }, AI1);
  completeTask(d.id, "やった", AI1);
  // 報告待ちの間は動かせない(#459。説明は、報告したAIだけが写せる。#876)。完了にした後は、同じ状態と説明を送れる
  assert.throws(() => updateTask(d.id, { description: "追記" }, AI2), /報告済み/);
  reviewTask(d.id, "approve", undefined, "human");
  assert.equal(updateTask(d.id, { status: "done", description: "追記" }, AI1)?.description, "追記");

  // 人間の置き場は動かせないので、AIの起票で確かめる(11回目から)
  const w = createTask({ title: "質問してから他者待ちへ", status: "todo", assigneeType: "ai" }, AI1);
  askQuestion(w.id, "誰に聞く?", undefined, AI1);
  const back = updateTask(w.id, { status: "waiting_ext", waitingFor: "経理の山田さん" }, AI1)!;
  assert.equal(placeOf(back!), "waiting_ext");
  assert.equal(back.waitingFor, "経理の山田さん");

  const e = createTask({ title: "条件なし", status: "todo", assigneeType: "ai" }, "human");
  assert.ok(updateTask(e.id, { acceptance: "" }, AI1));
});

test("削除: 人間が欄を変えたAIの起票は消せない。削除と子の付け替えを記録する", () => {
  const t = createTask({ title: "優先度を人間が変えた", status: "todo", assigneeType: "ai" }, AI1);
  updateTask(t.id, { priority: 1 }, "human");
  throwsWith(() => deleteTask(t.id, AI1), /削除できる/);
  const p = createTask({ title: "消す親", status: "todo", assigneeType: "ai" }, AI1);
  const c = createTask({ title: "残る子", parentId: p.id }, AI1);
  deleteTask(p.id, AI1);
  assert.equal(logsOf(p.id, "delete").length, 1);
  assert.ok(logsOf(c.id, "update").some((l) => JSON.parse(l.detail!).reason === "parent_deleted"));
});

test("端末の識別子: タイトルに同じ文字列を含む別の起票を返さない", () => {
  createTask({ title: "メモ zzzzzzzz1 を含む" }, "human");
  const t = createTask({ title: "本物" }, "human", { clientId: "zzzzzzzz1" });
  assert.equal(findTaskByClientId("zzzzzzzz1")?.id, t.id);
});

test("待ち相手: 判断待ちから他者待ちへ相手を書いて戻すと、その相手になる。Backlog・Inbox へ戻すと消す", () => {
  const t = createTask({ title: "相手が変わる", status: "waiting_ext", waitingFor: "A社" }, "human");
  askQuestion(t.id, "催促する?", undefined, AI1);
  assert.equal(updateTask(t.id, { status: "waiting_ext", waitingFor: "B社" }, "human")?.waitingFor, "B社");
  for (const status of ["backlog", "inbox"] as const) {
    const u = createTask({ title: `他者待ちから ${status}`, status: "waiting_ext", waitingFor: "銀行" }, "human");
    assert.equal(updateTask(u.id, { status }, "human")?.waitingFor, null);
  }
});

test("占有: 人間担当のまま作業中にしたAIは占有する。claim は記録に残る", () => {
  const t = createTask({ title: "人間担当を手伝う", status: "todo" }, "human");
  assert.equal(updateTask(t.id, { status: "doing", assigneeType: "human" }, AI1)?.claimedBy, AI1);
  const u = createTask({ title: "claim の記録", status: "todo", assigneeType: "ai" }, "human");
  claimTask(u.id, AI1);
  assert.equal(logsOf(u.id, "claim").length, 1);
});

test("繰り返し: 次回分は優先度・説明・タグを引き継ぐ。先送り中でない次回分の予定日は差し戻しで動かさない", () => {
  const t = createTask(
    { title: "週次の報告", status: "todo", recur: "week", priority: 1, description: "手順", tags: ["ops"], scheduledDate: today(), assigneeType: "ai", acceptance: "OK" },
    "human"
  );
  updateTask(t.id, { status: "doing" }, AI1);
  reportWithOpenNext(t.id, AI1, "やった");
  const n = nextOf(t.id)[0];
  assert.equal(n.priority, 1);
  assert.equal(n.description, "手順");
  assert.deepEqual(JSON.parse(n.tags ?? "[]"), ["ops"]);
  updateTask(n.id, { status: "todo", scheduledDate: day(-1) }, "human");
  reviewTask(t.id, "reject", "数字が違う", "human");
  assert.equal(getTask(n.id)?.scheduledDate, day(-1));
});

test("差し戻しの後に質問したら、やり直しの欄には出さない(回答待ち)", () => {
  const t = createTask({ title: "差し戻し後に質問", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  completeTask(t.id, "やった", AI1);
  reviewTask(t.id, "reject", "足りない", "human");
  askQuestion(t.id, "何が足りない?", undefined, AI1);
  assert.ok(!listRejectedOpen().some((r) => r.task.id === t.id));
});

test("人間担当の占有切れは、🔓 の記録を残さない(占有だけ外す)", () => {
  const t = createTask({ title: "人間の物", status: "todo" }, "human");
  claimTask(t.id, AI1);
  backdate(t.id, { claimedAt: ago(30), updatedAt: ago(30) });
  releaseStaleAssignments();
  assert.equal(getTask(t.id)?.claimedBy, null);
  assert.equal(logsOf(t.id, "comment").length, 0);
});

test("取り下げは未回答の質問だけ。回答済みの回答は残す", () => {
  const t = createTask({ title: "2問", status: "todo", assigneeType: "ai" }, "human");
  const a = askQuestion(t.id, "1問目", undefined, AI1);
  askQuestion(t.id, "2問目", undefined, AI1);
  answerQuestion(a.id, "はい", "human");
  updateTask(t.id, { status: "todo" }, "human");
  assert.equal(questionsForTask(t.id).find((q) => q.id === a.id)?.answer, "はい");
});

test("報告の一覧: 日課の報告も自動承認の一覧に出さず、選ぶ前の報告に入る。古い順(#268)", () => {
  const t = createTask({ title: "日課の報告", status: "todo", assigneeType: "ai", recur: "day", acceptance: "OK", scheduledDate: today() }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  completeTask(t.id, "やった", AI1);
  assert.ok(!listAutoApproved().some((x) => x.id === t.id));
  assert.ok(listUnreviewed().some((x) => x.id === t.id));
  const a = createTask({ title: "古い完了", status: "todo", assigneeType: "ai" }, "human");
  updateTask(a.id, { status: "doing" }, AI1);
  completeTask(a.id, "やった", AI1);
  backdate(a.id, { completedAt: ago(100) });
  const b = createTask({ title: "新しい完了", status: "todo", assigneeType: "ai" }, "human");
  updateTask(b.id, { status: "doing" }, AI1);
  completeTask(b.id, "やった", AI1);
  const ids = listUnreviewed().map((x) => x.id);
  assert.ok(ids.indexOf(a.id) < ids.indexOf(b.id));
});

test("質問の入力: 長さ・選択肢の数を確かめる。未回答は古い順。差し戻し理由の型も確かめる", () => {
  const t = createTask({ title: "入力の確認", status: "todo", assigneeType: "ai" }, "human");
  throwsWith(() => askQuestion(t.id, "あ".repeat(5_001), undefined, AI1), /question text/);
  throwsWith(() => askQuestion(t.id, "多い", Array.from({ length: 11 }, (_, i) => String(i)), AI1), /options/);
  const u = createTask({ title: "先に質問", status: "todo", assigneeType: "ai" }, "human");
  const first = askQuestion(u.id, "先", undefined, AI1);
  const v = createTask({ title: "後に質問", status: "todo", assigneeType: "ai" }, "human");
  const second = askQuestion(v.id, "後", undefined, AI1);
  const ids = listOpenQuestions().map((q) => q.id);
  assert.ok(ids.indexOf(first.id) < ids.indexOf(second.id));
  const d = createTask({ title: "差し戻し理由", status: "todo", assigneeType: "ai" }, "human");
  updateTask(d.id, { status: "doing" }, AI1);
  completeTask(d.id, "やった", AI1);
  throwsWith(() => reviewTask(d.id, "reject", 123 as never, "human"), /reason/);
});

test("認証: 名前の無い Bearer は ai:unknown。長い名前は100字で切る", () => {
  process.env.API_TOKEN = "unit-token";
  const req = (actor?: string) =>
    ({
      headers: new Headers({ authorization: "Bearer unit-token", ...(actor ? { "x-actor-id": actor } : {}) }),
      cookies: { get: () => undefined },
    }) as never;
  assert.equal(authenticateApi(req()), ANONYMOUS_AI);
  assert.equal(authenticateApi(req("x".repeat(150))), `ai:${"x".repeat(100)}`);
  assert.equal(authenticateApi(req("ai:claude-code:alpha")), AI1);
});

test("クイック記法: 2つ目の ac: を残す。単語の途中の ac: で切らない。末尾のトークンを全部拾う", () => {
  assert.equal(parseQuickInput("調べる ac: 手順 ac: 出典", "2026-10-05").acceptance, "手順 ac: 出典");
  assert.equal(parseQuickInput("iMac:整理", "2026-10-05").title, "iMac:整理");
  const p = parseQuickInput("調べる ac: 3件以上 @ai p1", "2026-10-05");
  assert.equal(p.acceptance, "3件以上");
  assert.equal(p.assigneeType, "ai");
  assert.equal(p.priority, 1);
});

test("見え方: 取り下げの記録は人間の指示として添えない。claim しただけの Todo は作業中に出さない。締切の近い委任は締切順", () => {
  const t = createTask({ title: "取り下げの後", status: "todo", assigneeType: "ai" }, "human");
  updateTask(t.id, { status: "doing" }, AI1);
  askQuestion(t.id, "?", undefined, AI1);
  updateTask(t.id, { status: "doing" }, "human");
  claimTask(t.id, AI1);
  const item = sessionView(AI1).buckets.inProgress.find((i) => i.id === t.id);
  assert.ok(item);
  assert.equal(item?.detail?.humanComment, undefined);

  const c = createTask({ title: "claim だけ", status: "todo", assigneeType: "ai" }, "human");
  claimTask(c.id, AI1);
  assert.deepEqual(bucketsOf(c.id, AI1), ["delegatedTodo"]);

  const me = "ai:due-order";
  const later = createTask({ title: "3日後", status: "todo", assigneeType: "ai", assigneeId: "due-order", dueDate: day(3) }, "human");
  const now = createTask({ title: "今日", status: "todo", assigneeType: "ai", assigneeId: "due-order", dueDate: today() }, "human");
  const ids = sessionView(me).buckets.delegatedTodo.map((i) => i.id);
  assert.ok(ids.indexOf(now.id) < ids.indexOf(later.id));
});

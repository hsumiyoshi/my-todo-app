/**
 * 今日やりたい事と、今日の準備(#1478)。今日やるの行に一言を書き、AI に準備を頼む(質問649 の A)。
 * - 一言は今日の旗が付いている物だけ。その日だけ効く。メモだけでも残せる
 * - 頼むと、下調べ(#458)の子タスク「準備: 題名」ができる。締切は今日。開いている準備があれば重ねず、一言をコメントで渡す
 * - 準備の様子: 頼んだ → AIが準備中 → AIが質問しています → 準備できた → 受け取った(一言の下に出す)
 * - 付け外しも頼むのも人間だけ。AI の担当のタスクには頼めない
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { claimTask, completeTask, createTask, getChildren, getTask, getTaskActivity, updateTask, ValidationError } from "../lib/tasks";
import { requestTodayPrep, setToday, setTodayNote, todayPrepOf, todayTasks } from "../lib/todayMark";
import { PREP_STATE_LABEL, prepState, todayKey, todayNoteOf } from "../lib/todayMarkRules";
import { PREP_TAG } from "../lib/prep";
import { POST as todayPost } from "../app/api/today/route";

const AI = "ai:claude-code:app-dev";
const clear = () => getDb().run(sql`DELETE FROM tasks`);
const req = (body: unknown, headers: Record<string, string> = {}) =>
  new NextRequest("http://localhost/api/today", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

test("一言は今日の旗の物だけ。1行にそろえ、120文字まで。空で消える。前の日の一言は無い物", () => {
  clear();
  const t = createTask({ title: "提案を直す", status: "todo" }, "human");
  assert.throws(() => setTodayNote(t.id, "差を見たい", "human"), ValidationError, "旗の無い物には書けない");
  setToday(t.id, true, "human");
  const before = getTask(t.id)!;
  const logs = getTaskActivity(t.id).length;
  const noted = setTodayNote(t.id, "  前回の見積と\n並べて  差を見たい ", "human")!;
  assert.equal(noted.todayNote, "前回の見積と 並べて 差を見たい");
  assert.equal(getTask(t.id)!.updatedAt, before.updatedAt, "更新に数えない");
  assert.equal(getTaskActivity(t.id).length, logs, "履歴に残さない");
  assert.throws(() => setTodayNote(t.id, "あ".repeat(121), "human"), ValidationError);
  assert.throws(() => setTodayNote(t.id, 3, "human"), ValidationError);
  assert.equal(setTodayNote(t.id, "  ", "human")!.todayNote, null, "空で消える");
  assert.throws(() => setTodayNote(t.id, "書く", AI), ValidationError, "AI は書けない");
  assert.equal(todayNoteOf({ todayOn: "2026-12-16", todayNote: "昨日の一言" }, "2026-12-17"), null);
  assert.equal(todayNoteOf({ todayOn: "2026-12-17", todayNote: "今日の一言" }, "2026-12-17"), "今日の一言");
  assert.equal(setTodayNote("nope", "x", "human"), null);
});

test("頼むと「準備: 題名」の下調べの子タスク。締切は今日。親にも一言が残る。重ねて頼むと一言をコメントで渡す", () => {
  clear();
  const t = createTask({ title: "見積の比較表", status: "todo", project: "company" }, "human");
  setToday(t.id, true, "human");
  assert.throws(() => requestTodayPrep(t.id, "", "human"), ValidationError, "一言が無いと頼まない");
  const res = requestTodayPrep(t.id, "前回の3社と並べたい", "human")!;
  assert.ok(res.created);
  const child = res.child;
  assert.equal(child.title, "準備: 見積の比較表");
  assert.ok(child.tags.includes(PREP_TAG));
  assert.equal(child.assigneeType, "ai");
  assert.equal(child.assigneeId, null, "名指しが無ければ共有プール(持ち場の AI が拾う)");
  assert.equal(child.project, "company", "持ち場を受け継ぐ");
  assert.equal(child.dueDate, todayKey(), "締切は今日");
  assert.equal(child.parentId, t.id);
  assert.match(child.description ?? "", /今日の準備です/);
  assert.match(child.description ?? "", /今日やりたい事: 前回の3社と並べたい/);
  assert.equal(getTask(t.id)!.todayNote, "前回の3社と並べたい");
  assert.ok(getTaskActivity(t.id).some((a) => a.action === "comment" && (a.detail ?? "").includes("今日の準備を #")));
  // 重ねて頼むと、子タスクは増やさず、一言をコメントで渡す
  const again = requestTodayPrep(t.id, "差の大きい所だけ", "human")!;
  assert.equal(again.created, false);
  assert.equal(again.child.id, child.id);
  assert.equal(getChildren(t.id).filter((c) => c.tags.includes(PREP_TAG)).length, 1);
  assert.ok(getTaskActivity(child.id).some((a) => a.action === "comment" && (a.detail ?? "").includes("今日やりたい事(書き直し): 差の大きい所だけ")));
  assert.equal(getTask(t.id)!.todayNote, "差の大きい所だけ");
  // 名指しして頼める
  const u = createTask({ title: "年賀状の宛名", status: "todo" }, "human");
  setToday(u.id, true, "human");
  assert.equal(requestTodayPrep(u.id, "住所の変わった人", "human", "claude-code:private")!.child.assigneeId, "claude-code:private");
});

test("AI の担当のタスク・旗の無いタスク・AI からは頼めない", () => {
  clear();
  const ai = createTask({ title: "AI の調べ物", status: "todo", assigneeType: "ai" }, "human");
  setToday(ai.id, true, "human");
  assert.throws(() => requestTodayPrep(ai.id, "急いで", "human"), ValidationError);
  assert.equal(setTodayNote(ai.id, "メモだけ", "human")!.todayNote, "メモだけ", "メモは書ける");
  const plain = createTask({ title: "旗なし", status: "todo" }, "human");
  assert.throws(() => requestTodayPrep(plain.id, "やりたい", "human"), ValidationError);
  const h = createTask({ title: "人の物", status: "todo" }, "human");
  setToday(h.id, true, "human");
  assert.throws(() => requestTodayPrep(h.id, "やりたい", AI), ValidationError);
  assert.equal(getChildren(h.id).length, 0);
});

test("準備の様子: 頼んだ → AIが準備中 → AIが質問しています → 準備できた → 受け取った", () => {
  assert.equal(prepState({ status: "todo" }), "asked");
  assert.equal(prepState({ status: "todo", claimedBy: "ai:claude-code:haruki" }), "working");
  assert.equal(prepState({ status: "doing" }), "working");
  assert.equal(prepState({ status: "waiting" }), "asking");
  assert.equal(prepState({ status: "doing", reportedAt: "2026-12-17T03:00:00Z" }), "ready");
  assert.equal(prepState({ status: "done", reportedAt: "2026-12-17T03:00:00Z" }), "received");
  assert.equal(prepState({ status: "archived" }), "dropped");
  assert.equal(PREP_STATE_LABEL.ready, "準備できた");

  clear();
  const t = createTask({ title: "提案を直す", status: "todo" }, "human");
  setToday(t.id, true, "human");
  assert.equal(todayPrepOf(getTask(t.id)!), null, "頼む前は無い");
  const { child } = requestTodayPrep(t.id, "直す所を並べたい", "human", "claude-code:haruki")!;
  const state = () => todayTasks().find((x) => x.id === t.id)!.todayPrep;
  assert.deepEqual(state(), { id: child.id, seq: child.seq, state: "asked", ai: "claude-code:haruki" });
  claimTask(child.id, "ai:claude-code:haruki");
  assert.equal(state()!.state, "working");
  completeTask(child.id, "何の話か: 準備の件です。直す所を5件並べました。\nあなたの分は、ありません。", "ai:claude-code:haruki");
  assert.equal(state()!.state, "ready");
  updateTask(child.id, { status: "done" }, "human");
  assert.equal(state()!.state, "received", "受け取った後も、その日は出す");
});

test("前の日に頼んで閉じた下調べは、今日の準備として出さない", () => {
  clear();
  const t = createTask({ title: "棚を買う", status: "todo" }, "human");
  const old = createTask({ title: "下調べ: 棚を買う", status: "done", assigneeType: "ai", parentId: t.id, tags: [PREP_TAG] }, "human");
  getDb().run(sql`UPDATE tasks SET created_at = '2020-01-01T00:00:00.000Z' WHERE id = ${old.id}`);
  setToday(t.id, true, "human");
  assert.equal(todayPrepOf(getTask(t.id)!), null);
});

test("REST: note はメモだけ、prep は頼む。形の違う物・AI は断る", async () => {
  clear();
  const t = createTask({ title: "振り返りを書く", status: "todo" }, "human");
  setToday(t.id, true, "human");
  const memo = await todayPost(req({ note: { id: t.id, text: "止まった3件を見る" } }));
  assert.equal(memo.status, 200);
  assert.equal(getTask(t.id)!.todayNote, "止まった3件を見る");
  assert.equal(getChildren(t.id).length, 0, "メモだけでは頼まない");
  const asked = await todayPost(req({ prep: { id: t.id, text: "止まった3件を見る", assigneeId: "claude-code:app-dev" } }));
  assert.equal(asked.status, 201);
  assert.equal(((await asked.json()) as { child: { assigneeId: string } }).child.assigneeId, "claude-code:app-dev");
  assert.equal((await todayPost(req({ prep: { id: t.id, text: "x", assigneeId: 3 } }))).status, 400);
  assert.equal((await todayPost(req({ note: { id: "nope", text: "x" } }))).status, 404);
  assert.equal((await todayPost(req({ prep: { id: "nope", text: "x" } }))).status, 404);
  assert.equal((await todayPost(req({ other: true }))).status, 400);
  process.env.API_TOKEN = "today-1478-route";
  try {
    const ai = { authorization: "Bearer today-1478-route", "x-actor-id": "claude-code:app-dev" };
    assert.equal((await todayPost(req({ note: { id: t.id, text: "AI" } }, ai))).status, 403);
  } finally {
    delete process.env.API_TOKEN;
  }
  // 一覧の口は、今日の準備の様子を添える
  assert.equal(todayTasks()[0].todayPrep?.state, "asked");
});

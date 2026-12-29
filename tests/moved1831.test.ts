/**
 * #1831: 「最後に動いた」。人間か AI が、タスクの中身を最後に変えた時刻・だれが・何を。
 * 自動の処理・印の付け外し・「読みました」では新しくしない
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { MovedAt, MovedLine } from "../components/MovedAt";
import { fullWhen, shortWhen, stamp } from "../components/when";
import { setPrerequisites } from "../lib/deps";
import { sectionsFor } from "../lib/listOrder";
import { movedWhat, nextMoved, readDetail, type Moved, type MovedLog } from "../lib/moved";
import { movedBefore } from "../lib/movedStore";
import { maskNight } from "../lib/night";
import { setPinned } from "../lib/pins";
import { runningPlans } from "../lib/plans";
import { answerQuestion, askQuestion } from "../lib/questions";
import { addComment, addMemo, addNote, claimTask, completeTask, createTask, getTask, listTasks, logActivity, reviewTask, updateTask, type Task } from "../lib/tasks";
import { setToday } from "../lib/todayMark";

const AI = "ai:claude-code:app-dev" as const;
const REPORT = "試しのタスクです。終わりました。\n\nあなたの分は、ありません";
const seen = (id: string) => {
  const t = getTask(id)!;
  return [t.movedBy, t.movedWhat];
};
/** 前の動きを、昔の事にする(同じ操作の続きと見なされないように) */
const age = (id: string, at = "2020-01-01T00:00:00.000Z") => getDb().run(sql`UPDATE tasks SET moved_at = ${at}, moved_by = 'human', moved_what = '昔' WHERE id = ${id}`);
const make = (over: Record<string, unknown> = {}): Task => createTask({ title: "本棚を片付ける", status: "todo", ...over }, "human");
const log = (over: Partial<MovedLog> = {}): MovedLog => ({ actor: "human", action: "comment", detail: { text: "x" }, at: "2031-01-01T00:00:00.000Z", ...over });

test("作った時刻から始まり、人間と AI が動かすたびに、だれが・何をと一緒に新しくなる", () => {
  const t = make({ assigneeType: "ai" });
  assert.deepEqual([t.movedAt, t.movedBy, t.movedWhat], [t.createdAt, "human", "作成"], "作った時の返事にも入る");
  assert.deepEqual(seen(t.id), ["human", "作成"]);
  age(t.id);
  claimTask(t.id, AI);
  assert.deepEqual(seen(t.id), [AI, "着手"]);
  assert.ok(getTask(t.id)!.movedAt! > "2020-01-02");
  updateTask(t.id, { dueDate: "2031-02-01", description: "上の段から" }, AI);
  assert.deepEqual(seen(t.id), [AI, "説明・締切"]);
  updateTask(t.id, { scheduledDate: "2031-01-30", priority: 1 }, AI);
  assert.deepEqual(seen(t.id), [AI, "説明・締切・予定など"], "続けて直した分は、1つの記録にまとまる");
  addComment(t.id, "上の段は済みました", AI);
  assert.deepEqual(seen(t.id), [AI, "コメント"]);
  updateTask(t.id, { status: "doing" }, "human");
  assert.deepEqual(seen(t.id), ["human", "状態"]);
  age(t.id);
  addMemo(t.id, "ねじを買う");
  assert.deepEqual(seen(t.id), ["human", "覚え書き"]);
  const other = make();
  setPrerequisites(t.id, [other.id], "human");
  age(t.id);
  setPrerequisites(t.id, [], AI, { replaceAll: true });
  assert.deepEqual(seen(t.id), [AI, "前提"]);
});

test("質問・回答・報告・続けて依頼・完了を、その言葉で出す。一緒に動いた状態や日付では置き換えない", () => {
  const t = make({ assigneeType: "ai" });
  claimTask(t.id, AI);
  const first = askQuestion(t.id, "どの棚からやりますか", ["上", "下"], AI);
  assert.deepEqual(seen(t.id), [AI, "質問"]);
  age(t.id);
  const second = askQuestion(t.id, "古い本は残しますか", ["残す", "残さない"], AI);
  assert.deepEqual(seen(t.id), [AI, "質問"], "判断待ちのまま、もう1つ聞いた");
  age(t.id);
  answerQuestion(first.id, "上", "human");
  answerQuestion(second.id, "残す", "human");
  assert.equal(getTask(t.id)!.status, "todo");
  assert.deepEqual(seen(t.id), ["human", "回答"]);
  completeTask(t.id, REPORT, AI);
  assert.deepEqual(seen(t.id), [AI, "報告"]);
  reviewTask(t.id, "reject", "下の段もお願い", "human");
  assert.deepEqual(seen(t.id), ["human", "続けて依頼"]);
  updateTask(t.id, { status: "done" }, "human");
  assert.deepEqual(seen(t.id), ["human", "完了"]);
  updateTask(t.id, { status: "archived" }, "human");
  assert.deepEqual(seen(t.id), ["human", "Archive"]);
});

test("裏の処理と印では、新しくしない", () => {
  const t = make();
  age(t.id);
  setPinned(t.id, true, "human");
  setToday(t.id, true, "human");
  updateTask(t.id, { sortOrder: 5 }, "human");
  addNote(t.id, "📅 予定に合わせて締切を変更", "human");
  logActivity(t.id, "system", "status_change", { from: "backlog", to: "todo" });
  logActivity(t.id, "system", "comment", { text: "24時間止まったため戻した" });
  logActivity(t.id, "system", "release", {});
  logActivity(t.id, AI, "unclaim", {});
  logActivity(t.id, AI, "reference", { text: "型" });
  assert.equal(getTask(t.id)!.movedAt, "2020-01-01T00:00:00.000Z");
  assert.deepEqual(seen(t.id), ["human", "昔"]);
  // 消えたタスクへの記録でも落ちない
  logActivity("no-such-task", "human", "comment", { text: "x" });
});

test("何が動いたかの決まり: 種類の付いたコメント・数えない欄・知らない記録", () => {
  const kinds = ["report", "answer", "reject", "withdraw", undefined, "read"].map((kind) => movedWhat(log({ detail: kind ? { text: "x", kind } : { text: "x" } })));
  assert.deepEqual(kinds, ["報告", "回答", "続けて依頼", "質問の取り下げ", "コメント", null]);
  assert.equal(movedWhat(log({ detail: { text: "x", kind: "note" } })), null);
  assert.equal(movedWhat(log({ actor: "clone", detail: { text: "x", kind: "answer" } })), "回答");
  assert.equal(movedWhat(log({ actor: "chief", action: "update", detail: { assigneeType: "ai", assigneeId: "a" } })), "担当");
  assert.equal(movedWhat(log({ actor: "omi", action: "create" })), null, "知らない書き手は数えない");
  assert.equal(movedWhat(log({ action: "update", detail: { reason: "x", sortOrder: 1 } })), null);
  assert.equal(movedWhat(log({ action: "update", detail: { waitingFor: "管理会社" } })), "待ち相手");
  assert.equal(movedWhat(log({ action: "review", detail: { result: "undo" } })), "取り消し");
  assert.equal(movedWhat(log({ action: "review", detail: {} })), "報告への答え");
  assert.equal(movedWhat(log({ action: "delete" })), null);
  assert.deepEqual([readDetail(null), readDetail("{壊れた"), readDetail("[1]"), readDetail('{"a":1}')], [{}, {}, {}, { a: 1 }]);
});

test("順の決まり: 古い記録で戻さない。別の人・時間がたった後の状態の変更は、そのまま数える", () => {
  const m = (at: string, by = "human", what = "コメント"): Moved => ({ at, by, what });
  const base = m("2031-01-01T00:00:00.000Z");
  const state = (over: Partial<MovedLog>) => log({ action: "status_change", detail: { to: "todo" }, ...over });
  assert.equal(nextMoved(base, log({ at: "2030-12-31T00:00:00.000Z" })), base);
  assert.equal(nextMoved(base, log({ actor: "system", at: "2031-01-02T00:00:00.000Z" })), base);
  assert.deepEqual(nextMoved(base, state({ at: "2031-01-01T00:00:01.000Z" })), m("2031-01-01T00:00:01.000Z"));
  assert.deepEqual(nextMoved(base, state({ at: "2031-01-01T00:00:03.000Z" })), m("2031-01-01T00:00:03.000Z", "human", "状態"));
  assert.deepEqual(nextMoved(base, state({ actor: AI, at: "2031-01-01T00:00:01.000Z" })), m("2031-01-01T00:00:01.000Z", AI, "状態"));
  assert.deepEqual(nextMoved(m(base.at, "human", "状態"), log({ action: "claim", detail: {}, at: "2031-01-01T00:00:01.000Z" }))?.what, "着手");
  assert.deepEqual(nextMoved(null, log()), base);
});

test("動いた順: 今日・きのう・7日のうち・それより前に分け、新しい順に並べる", () => {
  const row = (seq: number, movedAt: string | null, createdAt = "2031-01-01T00:00:00.000Z") => ({ id: String(seq), seq, status: "todo", assigneeType: "human", priority: null, dueDate: null, scheduledDate: null, waiting: 0, createdAt, movedAt });
  const at = (day: string, time = "10:00") => new Date(`${day}T${time}:00`).toISOString();
  const rows = [row(1, at("2031-01-20")), row(2, at("2031-01-28", "00:05")), row(3, at("2031-01-27", "23:55")), row(4, at("2031-01-21")), row(5, at("2031-01-28", "09:00")), row(6, null, at("2031-01-26"))];
  const got = sectionsFor(rows as never[], "moved", "2031-01-28") as { key: string; label: string | null; rows: { seq: number }[] }[];
  assert.deepEqual(
    got.map((s) => [s.label, s.rows.map((r) => r.seq)]),
    [
      ["今日動いた", [5, 2]],
      ["きのう動いた", [3]],
      ["7日のうちに動いた", [6, 4]],
      ["7日より長く動いていない", [1]],
    ]
  );
  assert.deepEqual(sectionsFor([], "moved", "2031-01-28"), []);
});

test("夜の間: 預かっているタスクの行には、AI が夜に動かす前の時刻を出す", () => {
  const before = process.env.NIGHT_HOLD;
  process.env.NIGHT_HOLD = "on";
  try {
    const db = getDb();
    // サーバーの時刻で、夜の2時
    const NIGHT = new Date(2031, 2, 2, 2, 0).getTime();
    const iso = (day: number, h: number, m = 0) => new Date(2031, 2, day, h, m).toISOString();
    const t = make({ assigneeType: "ai" });
    const quiet = make({ assigneeType: "ai" });
    const read = make({ assigneeType: "ai" });
    const work = make({ assigneeType: "ai" });
    const put = (id: string, actor: string, at: string, action = "comment") =>
      db.run(sql`INSERT INTO activity_log (task_id, actor, action, detail, created_at) VALUES (${id}, ${actor}, ${action}, '{"text":"x"}', ${at})`);
    const state = (id: string, at: string, by: string) => db.run(sql`UPDATE tasks SET moved_at = ${at}, moved_by = ${by}, moved_what = 'コメント' WHERE id = ${id}`);
    db.run(sql`UPDATE activity_log SET created_at = ${iso(1, 9)} WHERE task_id IN (${t.id}, ${quiet.id}, ${read.id}, ${work.id})`);
    const evening = iso(1, 20);
    const late = iso(2, 1);
    for (const x of [t, quiet, read]) put(x.id, "human", evening);
    put(t.id, AI, late);
    state(t.id, late, AI);
    state(quiet.id, evening, "human");
    put(read.id, AI, late);
    put(read.id, "human", iso(2, 1, 30));
    state(read.id, iso(2, 1, 30), "human");
    put(work.id, AI, late, "claim");
    state(work.id, late, AI);
    const rows = () => listTasks({ statuses: ["todo"] }).filter((x) => [t.id, quiet.id, read.id, work.id].includes(x.id));
    const of = (list: Task[], id: string) => list.find((x) => x.id === id)!;
    const masked = maskNight(rows(), NIGHT);
    assert.deepEqual([of(masked, t.id).movedAt, of(masked, t.id).movedBy, of(masked, t.id).movedWhat], [evening, "human", "コメント"]);
    assert.equal(of(masked, quiet.id).movedAt, evening);
    assert.equal(of(masked, read.id).movedAt, iso(2, 1, 30), "人間が返した後は、もう読んでいる");
    assert.equal(of(masked, work.id).movedAt, late, "報告や質問の無い夜の着手は、預かっていないので、そのまま出す");
    assert.equal(of(maskNight(rows(), new Date(2031, 2, 2, 8).getTime()), t.id).movedAt, late, "朝には、そのまま");
    // 伏せるのは、AI が夜に書いた分だけ。昼の AI の分と、人間が夜に書いた分は残る
    put(quiet.id, AI, iso(1, 21));
    assert.equal(movedBefore(quiet.id, iso(2, 0))!.at, iso(1, 21));
    put(quiet.id, "human", iso(2, 3));
    put(quiet.id, AI, iso(2, 4));
    assert.deepEqual(movedBefore(quiet.id, iso(2, 0)), { at: iso(2, 3), by: "human", what: "コメント" });
    // 夜の記録しか無い時は、作った時刻にする
    db.run(sql`DELETE FROM activity_log WHERE task_id = ${t.id} AND created_at < ${late}`);
    assert.equal(movedBefore(t.id, iso(2, 0)), null);
    const bare = of(maskNight(rows(), NIGHT), t.id);
    assert.deepEqual([bare.movedAt, bare.movedBy, bare.movedWhat], [t.createdAt, "human", "作成"]);
  } finally {
    if (before === undefined) delete process.env.NIGHT_HOLD;
    else process.env.NIGHT_HOLD = before;
  }
});

test("計画の「N日 動きなし」も、同じ時刻で数える(自動の更新で戻らない)", () => {
  const parent = make({ title: "引っ越しの準備" });
  const child = make({ title: "見積りを集める", parentId: parent.id });
  make({ title: "荷物を減らす", parentId: parent.id });
  getDb().run(sql`UPDATE tasks SET moved_at = '2031-02-01T00:00:00.000Z' WHERE id = ${parent.id} OR parent_id = ${parent.id}`);
  getDb().run(sql`UPDATE tasks SET moved_at = '2031-02-03T00:00:00.000Z', updated_at = '2031-02-09T00:00:00.000Z' WHERE id = ${child.id}`);
  assert.equal(runningPlans().find((p) => p.parentId === parent.id)!.lastMovedAt, "2031-02-03T00:00:00.000Z");
});

test("時刻の書き方: 24時間までは「何分前」、その後は日付。詳細とコメントは、正確な日時も出す", () => {
  const now = new Date(2031, 0, 28, 17, 2).getTime();
  const iso = (...a: [number, number, number, number, number]) => new Date(...a).toISOString();
  const short = [iso(2031, 0, 28, 17, 2), iso(2031, 0, 28, 16, 50), iso(2031, 0, 28, 8, 0), iso(2031, 0, 27, 17, 3), iso(2031, 0, 27, 17, 2), iso(2030, 11, 3, 9, 5)];
  assert.deepEqual(short.map((x) => shortWhen(x, now)), ["たった今", "12分前", "9時間前", "23時間前", "01/27", "2030/12/03"]);
  assert.deepEqual(short.map((x) => fullWhen(x, now)), ["たった今 · 17:02", "12分前 · 16:50", "9時間前 · 8:00", "23時間前 · 01/27 17:03", "1日前 · 01/27 17:02", "2030/12/03 9:05"]);
  assert.equal(fullWhen(iso(2031, 0, 21, 17, 1), now), "01/21 17:01", "7日より前は、日時だけ");
  assert.equal(stamp(iso(2031, 0, 28, 0, 5), now), "01/28 0:05");
});

test("画面: 行には時刻と名前、詳細には何が動いたかも出す。値が無ければ何も出さない", () => {
  const task = { movedAt: new Date(Date.now() - 5 * 60_000).toISOString(), movedBy: "human", movedWhat: "コメント" };
  const row = renderToStaticMarkup(React.createElement(MovedAt, { task }));
  assert.match(row, /5分前・/);
  assert.match(row, /自分/);
  assert.match(renderToStaticMarkup(React.createElement(MovedLine, { task })), /最後に動いた: 5分前 · .*・自分\(コメント\)/);
  assert.equal(renderToStaticMarkup(React.createElement(MovedAt, { task: { ...task, movedAt: null } })), "");
  assert.equal(renderToStaticMarkup(React.createElement(MovedLine, { task: {} })), "");
});

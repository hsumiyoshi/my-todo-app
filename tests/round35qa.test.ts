/**
 * 35回目の QA。今のテストが素通りしそうな判定を固定する(今日やるの番号と日の境目・今日の準備・日付なしの仕分け・今週の目標の「あとで」)。
 * QA が作業場所で書いた。取り込む時に import を直し、「このとおり」に画面が見せた下書きの番号を渡す形にした(35回目の直し)
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { createTask, getChildren, getTask, updateTask } from "../lib/tasks";
import { requestTodayPrep, setToday, setTodayNote, todayPrepOf, toggleTodayNo } from "../lib/todayMark";
import { PREP_TAG } from "../lib/prep";
import { applyTriage, DROP_TAG, proposeTriage, skipTriage, triageQueue, triageTargets, triageView, TRIAGE_PER_RUN } from "../lib/clone/triage";
import { triageDue } from "../lib/clone/run";
import { hideWeekPrompt, weekPromptHidden } from "../lib/three/promptHide";
import { parseSlot } from "../lib/chat/slot";

const NOW = new Date("2026-12-17T10:00:00Z"); // 木曜(日本時間 19時)。テストの TZ が UTC でも東京でも、今日やるの日は 2026-12-17
const YESTERDAY = "2026-12-16";

function reset() {
  const db = getDb();
  for (const t of ["triage_drafts", "clone_runs", "ai_aside", "meta"]) db.run(sql.raw(`DELETE FROM ${t}`));
  db.run(sql`DELETE FROM tasks`);
}
/** 画面が見せる下書きの番号(「このとおり」はこの番号を送る) */
const shownIds = (dest: string) => (triageView(NOW).buckets.find((b) => b.dest === dest)?.items ?? []).map((it) => it.draftId);
const mk = (title: string, extra: Record<string, unknown> = {}) => createTask({ title, status: "todo", ...extra }, "human");
const noOf = (id: string) => getDb().get<{ n: number | null }>(sql`SELECT today_no AS n FROM tasks WHERE id = ${id}`)!.n;
const flagYesterday = (id: string, no: number | null) =>
  getDb().run(sql`UPDATE tasks SET today_on = ${YESTERDAY}, today_at = ${"2026-12-16T01:00:00.000Z"}, today_no = ${no} WHERE id = ${id}`);

// ---- 今日やる(#1477)。前の日の旗と番号 ----

test("前の日に番号の付いた旗を今日付け直すと、番号は無い(前の日の番号を今日に持ち越さない)", () => {
  reset();
  const a = mk("前の日に2番だった物");
  flagYesterday(a.id, 2);
  setToday(a.id, true, "human", NOW);
  assert.equal(noOf(a.id), null);
  assert.equal(getTask(a.id)!.todayOn, "2026-12-17");
});

test("前の日の番号の付いた旗を外しても、今日の番号は詰めない", () => {
  reset();
  const old = mk("前の日の1番");
  flagYesterday(old.id, 1);
  const b = mk("今日の1番");
  const c = mk("今日の2番");
  for (const t of [b, c]) {
    setToday(t.id, true, "human", NOW);
    toggleTodayNo(t.id, "human", NOW);
  }
  assert.deepEqual([noOf(b.id), noOf(c.id)], [1, 2]);
  setToday(old.id, false, "human", NOW);
  assert.deepEqual([noOf(b.id), noOf(c.id)], [1, 2]);
});

test("今日の番号を外して詰めても、前の日の番号は動かさない", () => {
  reset();
  const old = mk("前の日の5番");
  flagYesterday(old.id, 5);
  const b = mk("今日の1番");
  setToday(b.id, true, "human", NOW);
  toggleTodayNo(b.id, "human", NOW);
  toggleTodayNo(b.id, "human", NOW);
  assert.equal(noOf(old.id), 5);
});

// ---- 今日やりたい事と今日の準備(#1478) ----

test("今日やりたい事は、今日の旗がある物だけに書ける(旗が無い・前の日の旗は断る)", () => {
  reset();
  const none = mk("旗の無い物");
  assert.throws(() => setTodayNote(none.id, "やりたい", "human", NOW), /旗を付けて/);
  const old = mk("前の日の旗");
  flagYesterday(old.id, null);
  assert.throws(() => setTodayNote(old.id, "やりたい", "human", NOW), /旗を付けて/);
  assert.equal(getTask(old.id)!.todayNote ?? null, null);
});

test("今日やりたい事は、AI の名では書けない", () => {
  reset();
  const t = mk("今日やる物");
  setToday(t.id, true, "human", NOW);
  assert.throws(() => setTodayNote(t.id, "AI が書く", "ai:claude-code:review", NOW), /人間だけ/);
  assert.equal(getTask(t.id)!.todayNote ?? null, null);
});

test("空の一言では今日の準備を頼めない。子タスクも作らない", () => {
  reset();
  const t = mk("今日やる物");
  setToday(t.id, true, "human", NOW);
  assert.throws(() => requestTodayPrep(t.id, "   ", "human", undefined, NOW), /書いてから/);
  assert.equal(getChildren(t.id).length, 0);
});

test("旗の前に取り下げた下調べは、今日の準備に出さない", () => {
  reset();
  const t = mk("今日やる物");
  const kid = createTask({ title: "下調べ: 前の物", status: "todo", assigneeType: "ai", parentId: t.id, tags: [PREP_TAG] }, "human");
  updateTask(kid.id, { status: "archived" }, "human");
  getDb().run(sql`UPDATE tasks SET created_at = ${"2026-12-16T00:00:00.000Z"} WHERE id = ${kid.id}`);
  setToday(t.id, true, "human", NOW);
  assert.equal(todayPrepOf(getTask(t.id)!), null);
});

test("共有プールの準備を AI が着手したら、準備の AI はその AI の名前(ai: を外す)", () => {
  reset();
  const t = mk("今日やる物");
  setToday(t.id, true, "human", NOW);
  const kid = createTask({ title: "準備: 今日やる物", status: "todo", assigneeType: "ai", parentId: t.id, tags: [PREP_TAG] }, "human");
  getDb().run(sql`UPDATE tasks SET claimed_by = ${"ai:claude-code:x"} WHERE id = ${kid.id}`);
  const p = todayPrepOf(getTask(t.id)!);
  assert.equal(p?.ai, "claude-code:x");
});

// ---- 日付なしの仕分け(#1485) ----

test("やめる候補を2回当てても、札は1つだけ(当てた後も日付なしに残り、次の回でまた下書きされる)", () => {
  reset();
  const t = mk("たぶん要らない物");
  proposeTriage([{ seq: t.seq, dest: "drop", why: "半年触っていない" }], triageTargets(NOW), null, NOW);
  applyTriage("drop", "human", NOW, shownIds("drop"));
  assert.ok(triageQueue(NOW).some((x) => x.task.id === t.id), "当てた後も下書きを待つ対象に戻る(今の決まり)");
  proposeTriage([{ seq: t.seq, dest: "drop", why: "半年触っていない" }], triageTargets(NOW), null, NOW);
  applyTriage("drop", "human", NOW, shownIds("drop"));
  assert.equal(getTask(t.id)!.tags.filter((x) => x === DROP_TAG).length, 1);
});

test("AI に下調べを頼む行き先は、下書きの訳を子タスクに渡す", () => {
  reset();
  const t = mk("引越しの手続き");
  proposeTriage([{ seq: t.seq, dest: "ai", why: "役所の窓口を先に調べる" }], triageTargets(NOW), null, NOW);
  applyTriage("ai", "human", NOW, shownIds("ai"));
  const kids = getChildren(t.id);
  assert.equal(kids.length, 1);
  assert.match(kids[0].description ?? "", /仕分けの下書きから: 役所の窓口を先に調べる/);
});

test("当てた後に「外す」を押しても、当てた記録は外した記録に変わらない", () => {
  reset();
  const t = mk("古い資料");
  proposeTriage([{ seq: t.seq, dest: "later", why: "急がない" }], triageTargets(NOW), null, NOW);
  applyTriage("later", "human", NOW, shownIds("later"));
  assert.equal(skipTriage(t.id, "human", NOW), false);
  const rows = getDb().all<{ status: string }>(sql`SELECT status FROM triage_drafts WHERE task_id = ${t.id}`);
  assert.deepEqual(rows.map((r) => r.status), ["applied"]);
});

test("1回に下書きする数は40件まで", () => {
  reset();
  for (let i = 0; i < TRIAGE_PER_RUN + 1; i++) mk(`日付なし ${i}`);
  assert.equal(triageTargets(NOW).length, TRIAGE_PER_RUN + 1);
  assert.equal(triageQueue(NOW).length, TRIAGE_PER_RUN);
});

test("下書きの対象は、長く動いていない順", () => {
  reset();
  const fresh = mk("昨日触った物");
  const old = mk("30日触っていない物");
  getDb().run(sql`UPDATE tasks SET updated_at = ${"2026-12-16T00:00:00.000Z"} WHERE id = ${fresh.id}`);
  getDb().run(sql`UPDATE tasks SET updated_at = ${"2026-11-17T00:00:00.000Z"} WHERE id = ${old.id}`);
  assert.deepEqual(triageTargets(NOW).map((t) => t.task.title), ["30日触っていない物", "昨日触った物"]);
});

test("子が全部 Archive の親は、計画の親とみなさず下書きする", () => {
  reset();
  const p = mk("子を片付けた親");
  const kid = mk("片付けた子", { parentId: p.id });
  updateTask(kid.id, { status: "archived" }, "human");
  assert.ok(triageTargets(NOW).some((t) => t.task.id === p.id));
});

test("「あとで」の物は下書きしない", () => {
  reset();
  const t = mk("あとでにした物");
  mk("ふつうの物");
  getDb().run(sql`INSERT INTO ai_aside (task_id, at) VALUES (${t.id}, ${NOW.toISOString()})`);
  const titles = triageTargets(NOW).map((x) => x.task.title);
  assert.ok(!titles.includes("あとでにした物"));
  assert.ok(titles.includes("ふつうの物"));
});

test("仕分けの回が失敗したら、6時間は動かさない。過ぎたら動かす", () => {
  reset();
  mk("日付なしの物");
  const at = new Date(NOW.getTime() - 60 * 60_000).toISOString();
  getDb().run(sql`INSERT INTO clone_runs (kind, trigger, status, started_at, finished_at) VALUES ('triage', 'hourly', 'failed', ${at}, ${at})`);
  assert.equal(triageDue(NOW), false);
  assert.equal(triageDue(new Date(NOW.getTime() + 6 * 60 * 60_000)), true);
});

test("今週やるの空いた日は、済んだ物を数えない", () => {
  reset();
  for (let i = 0; i < 3; i++) {
    const d = mk(`今日済んだ ${i}`, { scheduledDate: "2026-12-17" });
    updateTask(d.id, { status: "done" }, "human");
  }
  mk("金曜の物", { scheduledDate: "2026-12-18" });
  mk("土曜の物", { scheduledDate: "2026-12-19" });
  const t = mk("今週やる物");
  proposeTriage([{ seq: t.seq, dest: "week", why: "今週の目標に近い" }], triageTargets(NOW), null, NOW);
  applyTriage("week", "human", NOW, shownIds("week"));
  assert.equal(getTask(t.id)!.scheduledDate, "2026-12-17");
});

// ---- 今週の目標を選ぶ欄(#1496) ----

test("「あとで」はその日だけ。同じ週の次の日は、選ぶ欄を閉じない", () => {
  reset();
  hideWeekPrompt("today", "2026-12-20");
  assert.equal(weekPromptHidden("2026-12-20"), true);
  assert.equal(weekPromptHidden("2026-12-21"), false);
});

// ---- 秘書の札の時刻(#1510) ----

test("札の時刻は、長音・全角のダッシュでつないでも読む(「10:00ー11:00」「10:00—11:00」)", () => {
  for (const raw of ["10:00ー11:00", "10:00—11:00", "10:00–11:00", "10:00―11:00", "10:00−11:00"]) assert.deepEqual(parseSlot(raw), { start: 600, end: 660 }, raw);
});

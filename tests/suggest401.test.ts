/** #401 AIのおすすめ: AIが今あるタスクのリマインドと新しいことの提案を出し、人間が答える。開きそうな時刻に1日1回知らせる */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "../lib/db";
import { createTask, getTask, todayStr, updateTask } from "../lib/tasks";
import { addSuggestions, answerSuggestion, DISMISS_DAYS, listOpenSuggestions } from "../lib/suggest/store";
import { suggestionContext } from "../lib/suggest/context";
import { DEFAULT_HOUR, likelyOpenHour, notifyHour, suggestionNotice } from "../lib/suggest/timing";
import { GET as listRoute } from "../app/api/suggestions/route";
import { POST as answerRoute } from "../app/api/suggestions/[id]/route";

const H = "human";
const AI = "ai:claude-code:private";
const add = (title: string, o: Record<string, unknown> = {}) => createTask({ title, status: "todo", assigneeType: "human", ...o }, H);
const daysAgoIso = (n: number) => new Date(Date.now() - n * 86400_000).toISOString();
const setRow = (id: string, col: "updated_at" | "completed_at" | "created_at", iso: string) =>
  getDb().run(sql`UPDATE tasks SET ${sql.raw(col)} = ${iso} WHERE id = ${id}`);
const clearSuggestions = () => getDb().run(sql`DELETE FROM suggestions`);
const clearViews = () => getDb().run(sql`DELETE FROM page_views`);
const view = (at: Date) =>
  getDb().run(sql`INSERT INTO page_views (at, kind, path, device, sid) VALUES (${at.toISOString()}, 'view', '/', 'phone', 's')`);

test("出す: リマインドは人間の今あるタスク、提案は題名。組は最新だけが答え待ちに残る", () => {
  clearSuggestions();
  const t = add("SG401 歯医者の予約", { dueDate: "2031-01-10" });
  const first = addSuggestions([{ kind: "remind", task_id: t.id, reason: "締切が近い", step: "電話番号を調べる" }], AI, todayStr());
  assert.equal(first[0].title, "SG401 歯医者の予約", "リマインドの題名はタスクの題名");
  assert.equal(first[0].task?.dueDate, "2031-01-10");
  const second = addSuggestions(
    [
      { kind: "new", title: "SG401 換気扇の掃除", reason: "去年の今ごろに済ませた", step: "洗剤を買う" },
      { kind: "remind", task_id: t.id, reason: "まだ取っていない" },
    ],
    AI,
    todayStr()
  );
  const open = listOpenSuggestions();
  assert.deepEqual(open.map((s) => s.id), [second[1].id, second[0].id], "リマインドを先に出す");
  assert.equal(open.length, 2, "前の組は下げる");
});

test("出せない物: 人間・件数の超過・AI担当・済み・今あるタスクと同じ提案・同じ物の重なり・長すぎる文", () => {
  clearSuggestions();
  const a = add("SG401 一");
  const b = add("SG401 二");
  const c = add("SG401 三");
  const d = add("SG401 四");
  const ai = createTask({ title: "SG401 AIの物", status: "todo", assigneeType: "ai" }, H);
  const done = add("SG401 済み");
  updateTask(done.id, { status: "done" }, H);
  const r = (id: string) => ({ kind: "remind", task_id: id, reason: "x" });
  assert.throws(() => addSuggestions([r(a.id)], H, todayStr()), /AIだけ/);
  assert.throws(() => addSuggestions([], AI, todayStr()), /1件以上/);
  assert.throws(() => addSuggestions([r(a.id), r(b.id), r(c.id), r(d.id)], AI, todayStr()), /リマインドは1回に3件まで/);
  const n = (title: string) => ({ kind: "new", title, reason: "x" });
  assert.throws(() => addSuggestions([n("SG401 甲"), n("SG401 乙"), n("SG401 丙")], AI, todayStr()), /提案は1回に2件まで/);
  assert.throws(() => addSuggestions([r(ai.id)], AI, todayStr()), /AI担当/);
  assert.throws(() => addSuggestions([r(done.id)], AI, todayStr()), /終わっているか判断待ち/);
  assert.throws(() => addSuggestions([{ kind: "remind", reason: "x" }], AI, todayStr()), /task_id/);
  assert.throws(() => addSuggestions([n("ＳＧ４０１　一")], AI, todayStr()), /今あるタスクと同じ/, "書き方の違いは同じとみなす");
  assert.throws(() => addSuggestions([r(a.id), r(a.id)], AI, todayStr()), /2回/);
  assert.throws(() => addSuggestions([{ kind: "new", title: "SG401 理由なし" }], AI, todayStr()), /理由を書いて/);
  assert.throws(() => addSuggestions([{ kind: "new", title: "x".repeat(101), reason: "y" }], AI, todayStr()), /100字まで/);
  assert.throws(() => addSuggestions([{ kind: "maybe", title: "x", reason: "y" }], AI, todayStr()), /remind か new/);
  assert.equal(listOpenSuggestions().length, 0, "断った時は何も出さない");
});

test("答える: 今日やる・後で・要らない・タスクにする。2回は答えられない", () => {
  clearSuggestions();
  const t = add("SG401 書類を出す", { status: "backlog" });
  const [remind, idea] = addSuggestions(
    [
      { kind: "remind", task_id: t.id, reason: "締切が近い" },
      { kind: "new", title: "SG401 車検の見積もり", reason: "前回から2年近い", step: "店に電話する" },
    ],
    AI,
    todayStr()
  );
  assert.throws(() => answerSuggestion(remind.id, "task", todayStr()), /today \/ later \/ dismiss/);
  assert.throws(() => answerSuggestion(idea.id, "today", todayStr()), /task \/ dismiss/);
  const r = answerSuggestion(remind.id, "today", todayStr());
  assert.equal(r.suggestion.state, "today");
  assert.equal(getTask(t.id)?.scheduledDate, todayStr());
  assert.equal(getTask(t.id)?.status, "todo", "Backlog は Todo に上げる");
  assert.throws(() => answerSuggestion(remind.id, "later", todayStr()), /もう答えて/);
  const made = answerSuggestion(idea.id, "task", todayStr());
  assert.equal(made.suggestion.state, "tasked");
  const created = getTask(made.suggestion.createdTaskId!);
  assert.equal(created?.title, "SG401 車検の見積もり");
  assert.equal(created?.status, "todo");
  assert.equal(created?.assigneeType, "human");
  assert.equal(created?.description, "AIのおすすめから(#401)\n理由: 前回から2年近い\n次の一歩: 店に電話する");
  assert.equal(listOpenSuggestions().length, 0);
  assert.throws(() => answerSuggestion(99999, "today", todayStr()), /見つかりません/);
});

test("要らないと答えた物は、しばらく出せない。日数が過ぎれば出せる", () => {
  clearSuggestions();
  const t = add("SG401 要らないリマインド");
  const [r, n] = addSuggestions(
    [
      { kind: "remind", task_id: t.id, reason: "x" },
      { kind: "new", title: "SG401 要らない提案", reason: "x" },
    ],
    AI,
    todayStr()
  );
  answerSuggestion(r.id, "dismiss", todayStr());
  answerSuggestion(n.id, "dismiss", todayStr());
  assert.throws(() => addSuggestions([{ kind: "remind", task_id: t.id, reason: "y" }], AI, todayStr()), /要らない/);
  assert.throws(() => addSuggestions([{ kind: "new", title: "SG401 要らない提案", reason: "y" }], AI, todayStr()), /要らない/);
  const later = new Date(Date.now() + (DISMISS_DAYS.remind + 1) * 86400_000);
  assert.equal(addSuggestions([{ kind: "remind", task_id: t.id, reason: "y" }], AI, todayStr(), later).length, 1, "リマインドは14日たてば出せる");
  assert.throws(() => addSuggestions([{ kind: "new", title: "SG401 要らない提案", reason: "y" }], AI, todayStr(), later), /要らない/, "提案は60日出せない");
});

test("後で: 答え待ちから外れ、次の組でまた出せる", () => {
  clearSuggestions();
  const t = add("SG401 後でにする物");
  const [s] = addSuggestions([{ kind: "remind", task_id: t.id, reason: "x" }], AI, todayStr());
  assert.equal(answerSuggestion(s.id, "later", todayStr()).suggestion.state, "later");
  assert.equal(listOpenSuggestions().length, 0);
  assert.equal(addSuggestions([{ kind: "remind", task_id: t.id, reason: "y" }], AI, todayStr()).length, 1);
});

test("対象のタスクが終わった・AI担当になったリマインドは、答えを待たずに下げる", () => {
  clearSuggestions();
  const a = add("SG401 先に済ませた");
  const b = add("SG401 AIに頼んだ");
  addSuggestions(
    [
      { kind: "remind", task_id: a.id, reason: "x" },
      { kind: "remind", task_id: b.id, reason: "x" },
    ],
    AI,
    todayStr()
  );
  updateTask(a.id, { status: "done" }, H);
  updateTask(b.id, { assigneeType: "ai" }, H);
  assert.deepEqual(listOpenSuggestions(), []);
});

test("材料: 締切・優先度・止まった物を候補にし、寝かせた物とAI担当は外す", () => {
  const today = todayStr();
  const over = add("SG401C 締切を過ぎた", { dueDate: "2020-01-01" });
  const p1 = add("SG401C 優先度が高い", { priority: 1 });
  const stale = add("SG401C 止まっている");
  setRow(stale.id, "updated_at", daysAgoIso(20));
  const fresh = add("SG401C 新しい普通の物");
  const deferred = add("SG401C 寝かせた", { scheduledDate: "2099-01-01", priority: 0 });
  const ai = createTask({ title: "SG401C AIの物", status: "todo", assigneeType: "ai", priority: 0 }, H);
  const ctx = suggestionContext(today);
  const ids = ctx.candidates.map((c) => c.id);
  assert.ok(ids.includes(over.id) && ids.includes(p1.id) && ids.includes(stale.id));
  assert.ok(!ids.includes(fresh.id), "理由の無い物は出さない");
  assert.ok(!ids.includes(deferred.id), "浮上日が先の物は出さない");
  assert.ok(!ids.includes(ai.id), "AI担当は出さない");
  assert.ok(ids.indexOf(over.id) < ids.indexOf(p1.id) && ids.indexOf(p1.id) < ids.indexOf(stale.id), "締切超過 → 優先度 → 止まった順");
  assert.match(ctx.candidates.find((c) => c.id === stale.id)!.why.join(), /20日触っていない/);
  assert.deepEqual(ctx.limits, { remind: 3, new: 2 });
  assert.ok(ctx.rules.length > 0 && ctx.weekday.length === 1);
});

test("材料: 繰り返し済ませた物は、いつもの間隔を過ぎたら出す。去年の今ごろの物も出す。今あるタスクと同じ物は出さない", () => {
  const today = todayStr();
  const done = (title: string, daysAgo: number) => {
    const t = add(title);
    updateTask(t.id, { status: "done" }, H);
    setRow(t.id, "completed_at", daysAgoIso(daysAgo));
  };
  done("SG401R 散髪", 100);
  done("SG401R 散髪", 70);
  done("SG401R 散髪", 40);
  done("SG401R 車の点検", 50);
  done("SG401R 車の点検", 10);
  done("SG401R 一度だけ", 300);
  done("SG401R 去年の大掃除", 360);
  done("SG401R 去年の別の物", 365);
  add("SG401R 去年の別の物");
  const ctx = suggestionContext(today);
  const cut = ctx.repeated.find((r) => r.title === "SG401R 散髪");
  assert.ok(cut, "30日おきの散髪は、40日たったので出す");
  assert.equal(cut!.everyDays, 30);
  assert.equal(cut!.times, 3);
  assert.ok(!ctx.repeated.some((r) => r.title === "SG401R 車の点検"), "40日おきで10日前なら、まだ出さない");
  assert.ok(!ctx.repeated.some((r) => r.title === "SG401R 一度だけ"), "1回だけの物は繰り返しではない");
  assert.ok(ctx.lastYear.some((r) => r.title === "SG401R 去年の大掃除"));
  assert.ok(!ctx.lastYear.some((r) => r.title === "SG401R 去年の別の物"), "今あるタスクと同じ物は出さない");
});

test("知らせる時刻: その日に最初に開いた時刻のいちばん多い物。記録が少なければ既定。早朝と深夜は避ける", () => {
  clearViews();
  const now = new Date(2031, 0, 20, 12, 0);
  assert.equal(likelyOpenHour(now), null);
  assert.equal(notifyHour(now), DEFAULT_HOUR);
  for (let d = 1; d <= 6; d++) {
    view(new Date(2031, 0, 20 - d, d <= 4 ? 9 : 20, 30));
    view(new Date(2031, 0, 20 - d, 22, 10));
  }
  assert.deepEqual(likelyOpenHour(now), { hour: 9, basedOn: 6 }, "その日の最初だけ数える");
  assert.equal(notifyHour(now), 9);
  clearViews();
  for (let d = 1; d <= 5; d++) view(new Date(2031, 0, 20 - d, 4, 0));
  assert.equal(notifyHour(now), 6, "早朝は6時に寄せる");
  clearViews();
});

test("知らせるか: 答え待ちがあり、時刻を過ぎ、出てから開いていない時だけ。開いていれば知らせずに済ませる", () => {
  clearSuggestions();
  clearViews();
  assert.deepEqual(suggestionNotice(new Date(2031, 0, 20, 12)), { skip: "none" });
  const t = add("SG401N 知らせる物");
  const created = new Date(Date.now() - 3600_000);
  addSuggestions(
    [
      { kind: "remind", task_id: t.id, reason: "x" },
      { kind: "new", title: "SG401N 提案A", reason: "x" },
    ],
    AI,
    todayStr(),
    created
  );
  const at = (h: number) => {
    const d = new Date();
    d.setHours(h, 5, 0, 0);
    return d;
  };
  assert.deepEqual(suggestionNotice(at(DEFAULT_HOUR - 1)), { skip: "early" });
  assert.deepEqual(suggestionNotice(at(23)), { skip: "late" });
  const r = suggestionNotice(at(Math.max(DEFAULT_HOUR, 12)));
  assert.ok("notice" in r);
  if ("notice" in r) {
    assert.equal(r.notice.title, "AIのおすすめ 2件");
    assert.equal(r.notice.body, "SG401N 知らせる物 / SG401N 提案A");
    assert.equal(r.notice.url, "/suggest");
  }
  view(new Date());
  const seen = suggestionNotice(at(Math.max(DEFAULT_HOUR, 12)));
  assert.equal("skip" in seen && seen.skip, "seen");
  clearViews();
});

test("画面の口は人間だけ。答えの間違いは 400、無い物は 404", async () => {
  clearSuggestions();
  const t = add("SG401 口");
  const [s] = addSuggestions([{ kind: "remind", task_id: t.id, reason: "x" }], AI, todayStr());
  const req = (url: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) =>
    new NextRequest(`http://localhost${url}`, {
      method: init.method ?? "GET",
      headers: { "content-type": "application/json", ...(init.headers ?? {}) },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
  process.env.API_TOKEN = "sg-401";
  try {
    const ai = { authorization: "Bearer sg-401", "x-actor-id": "claude-code:private" };
    assert.equal((await listRoute(req("/api/suggestions", { headers: ai }))).status, 403);
    assert.equal((await answerRoute(req(`/api/suggestions/${s.id}`, { method: "POST", body: { action: "today" }, headers: ai }), { params: Promise.resolve({ id: String(s.id) }) })).status, 403);
  } finally {
    delete process.env.API_TOKEN;
  }
  const list = await listRoute(req("/api/suggestions"));
  assert.equal(((await list.json()) as { suggestions: unknown[] }).suggestions.length, 1);
  const bad = await answerRoute(req(`/api/suggestions/${s.id}`, { method: "POST", body: { action: "task" } }), { params: Promise.resolve({ id: String(s.id) }) });
  assert.equal(bad.status, 400);
  const missing = await answerRoute(req("/api/suggestions/99999", { method: "POST", body: { action: "today" } }), { params: Promise.resolve({ id: "99999" }) });
  assert.equal(missing.status, 404);
  const okRes = await answerRoute(req(`/api/suggestions/${s.id}`, { method: "POST", body: { action: "today" } }), { params: Promise.resolve({ id: String(s.id) }) });
  assert.equal(okRes.status, 200);
});

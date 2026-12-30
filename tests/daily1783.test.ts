/**
 * 毎日の物(#1783)。毎日やる物に、朝、今日やるの旗を自動で立てる。
 * - 毎日の繰り返しと、AI が毎日のように作って人間に渡す物(題名から日付を抜いた形が同じ)
 * - 昼に作った物は、作った時に立てる。0時〜4時は立てない。前の日に作った物には立てない(寝る前に届いた物は残す。tests/nextDay1834.test.ts)
 * - 人間が外したら、その日は立て直さない。名前ごとに、自動をやめられる
 * - 番号は付けない。並びは人間が付けた物の下。今夜の順番でも、手を動かす物の下
 */
import "./setup";
import { afterEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { askQuestion } from "../lib/questions";
import { createTask, getTask, getTaskActivity, updateTask, type TaskInput } from "../lib/tasks";
import { dailyOff, dailySeries, raiseDailyMarks, setDailySeries } from "../lib/dailyMark";
import { calendarDay, isAutoMark, isDailyRecur, isDailyRun, seriesName, shiftDay } from "../lib/dailyMarkRules";
import { setToday, todayTasks, toggleTodayNo } from "../lib/todayMark";
import { sortToday, themeCounts } from "../lib/todayMarkRules";
import { eveningPool } from "../lib/evening/pool";
import { runReminderJob } from "../lib/reminderJob";
import { GET as todayGet, POST as todayPost } from "../app/api/today/route";

const AI = "ai:claude-code:news";
const clear = () => {
  getDb().run(sql`DELETE FROM tasks`);
  getDb().run(sql`DELETE FROM meta WHERE key = 'today.daily-off'`);
};
const at = (s: string) => new Date(s);
/** その時刻に起票する(作った時の旗も、その時刻で決まる) */
const made = (when: string, title: string, extra: Partial<TaskInput> = {}, actor = AI) => {
  mock.timers.enable({ apis: ["Date"], now: at(when) });
  try {
    return createTask({ title, status: "todo", ...extra }, actor);
  } finally {
    mock.timers.reset();
  }
};
const on = (id: string, day: string) => getTask(id)!.todayOn === day;
afterEach(() => mock.timers.reset());

test("題名から日付を抜いた形で、同じ物の続きかを見る", () => {
  assert.equal(seriesName("朝のまとめ 12/28"), "朝のまとめ");
  assert.equal(seriesName("朝のまとめ 2026-12-28"), "朝のまとめ");
  assert.equal(seriesName("朝のまとめ(2026/12/28)"), "朝のまとめ", "日付を包んだ括弧も抜く");
  assert.equal(seriesName("12月28日(月)の朝のまとめ"), "の朝のまとめ");
  assert.equal(seriesName("朝のまとめ １２／２８"), "朝のまとめ", "全角の数字も日付と見る");
  assert.equal(seriesName("朝のまとめ"), null, "日付の無い題名は、見分けない");
  assert.equal(seriesName("朝の  まとめ"), null, "空白をそろえただけの物は、日付ではない");
  assert.equal(seriesName("12/28"), null, "日付だけの題名");
  assert.equal(seriesName("版 1.2.3 を試す"), null);
});

test("毎日の繰り返し: 毎日・平日・週に5日以上。平日の物は、休みの日には当たらない", () => {
  // 2026-12-28 は月曜、12-26 は土曜、12-27 は日曜
  for (const r of ["day", "1d"]) assert.equal(isDailyRecur(r, "2026-12-26"), true, r);
  for (const r of ["weekday", "dow:12345"]) {
    assert.equal(isDailyRecur(r, "2026-12-28"), true, r);
    assert.equal(isDailyRecur(r, "2026-12-26"), false, r);
    assert.equal(isDailyRecur(r, "2026-12-27"), false, r);
  }
  assert.equal(isDailyRecur("dow:0123456", "2026-12-27"), true);
  for (const r of ["week", "2d", "dow:1234", "nth:22", "month", "", null, undefined]) assert.equal(isDailyRecur(r, "2026-12-28"), false, String(r));
  assert.equal(isDailyRun(["2026-12-26", "2026-12-28"]), true, "1日抜けても続き");
  assert.equal(isDailyRun(["2026-12-25", "2026-12-28"]), false, "3日空いたら、毎日の物ではない");
  assert.equal(isDailyRun(["2026-12-28"]), false);
  assert.equal(shiftDay("2026-12-31", 1), "2027-01-01");
  const tz = process.env.TZ;
  process.env.TZ = "Asia/Tokyo";
  try {
    assert.equal(calendarDay(new Date("2026-12-27T22:14:00Z")), "2026-12-28", "作った日は、日本の日で見る");
  } finally {
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  }
});

test("AI が続けて作った物は、作った時に旗が立つ。初めの日・人間が作った物・AI の担当・日付の無い物には立たない", () => {
  clear();
  const first = made("2026-12-27T07:14:00", "朝のまとめ 12/27");
  assert.equal(getTask(first.id)!.todayOn, null, "初めの日は、毎日の物か分からない");
  const second = made("2026-12-28T07:14:00", "朝のまとめ 2026-12-28");
  assert.equal(second.todayOn, "2026-12-28", "返す物にも旗が入っている");
  assert.equal(getTask(second.id)!.todayBy, "auto");
  assert.equal(getTask(second.id)!.todayNo, null, "番号は付けない");
  assert.equal(getTask(first.id)!.todayOn, null, "前の日の分には立てない");
  assert.equal(made("2026-12-28T09:00:00", "ほかのまとめ 12/28").todayOn, null, "名前が違う");
  assert.equal(made("2026-12-28T09:00:00", "朝のまとめ 12/28", {}, "human").todayOn, null, "人間が作った物");
  assert.equal(made("2026-12-28T09:00:00", "朝のまとめ 12/28", { assigneeType: "ai" }).todayOn, null, "AI の担当");
  assert.equal(made("2026-12-28T09:00:00", "朝のまとめ").todayOn, null, "日付の無い題名");
  assert.equal(getTaskActivity(second.id).filter((a) => a.action !== "create").length, 0, "タスクの更新に数えない");
});

test("同じ日に2つ作っただけでは、毎日の物ではない。人間の担当でない前の分は、続きに数えない", () => {
  clear();
  made("2026-12-28T07:00:00", "週のまとめ 12/28");
  assert.equal(made("2026-12-28T08:00:00", "週のまとめ 12/28").todayOn, null);
  made("2026-12-27T07:00:00", "点検 12/27", { assigneeType: "ai" });
  assert.equal(made("2026-12-28T07:00:00", "点検 12/28").todayOn, null);
  made("2026-12-25T07:00:00", "会議 12/25");
  assert.equal(made("2026-12-28T07:00:00", "会議 12/28").todayOn, null, "3日空いた");
});

test("朝4時の後に、毎日の繰り返しへ立てる。0時〜4時は立てない。先の日の分・待っている物・Backlog には立てない", () => {
  clear();
  const mk = (title: string, extra: Partial<TaskInput> = {}) => made("2026-12-27T20:00:00", title, { recur: "day", scheduledDate: "2026-12-28", ...extra }, "human");
  const a = mk("体操");
  const late = mk("前の日の残り", { scheduledDate: "2026-12-25" });
  const none = made("2026-12-28T01:00:00", "日付なし", { recur: "day" }, "human");
  assert.equal(none.todayOn, null, "0時〜4時は、作った時にも立てない");
  const off = [
    mk("明日の分", { scheduledDate: "2026-12-29" }),
    mk("週の分", { recur: "week" }),
    mk("いつかの分", { status: "backlog" }),
    mk("返事待ち", { waitingFor: "お店" }),
    mk("AI の分", { assigneeType: "ai" }),
  ];
  assert.equal(raiseDailyMarks(at("2026-12-28T03:24:00")).size, 0, "今日やるの日は、まだ前の日");
  const res = raiseDailyMarks(at("2026-12-28T04:24:00"));
  assert.deepEqual([...res.keys()].sort(), [a.id, late.id, none.id].sort());
  for (const t of off) assert.equal(getTask(t.id)!.todayOn, null, t.title);
  assert.equal(raiseDailyMarks(at("2026-12-28T05:24:00")).size, 0, "2回目は何もしない");
  assert.equal(raiseDailyMarks(at("2026-12-29T04:24:00")).has(a.id), true, "次の日も立てる");
});

test("答えを待つ物・報告が届いた物には立てない", () => {
  clear();
  const q = made("2026-12-27T20:00:00", "体操", { recur: "day" }, "human");
  askQuestion(q.id, "どちらにしますか", ["ア", "イ"], AI);
  const r = made("2026-12-27T20:00:00", "片付け", { recur: "day" }, "human");
  getDb().run(sql`UPDATE tasks SET reported_at = '2026-12-27T12:00:00.000Z', status = 'doing' WHERE id = ${r.id}`);
  assert.equal(raiseDailyMarks(at("2026-12-28T08:24:00")).size, 0);
});

test("夜中に作った物は、朝4時の後に立つ。今日の分が届いていれば、前の日の夜の分は立てない", () => {
  clear();
  made("2026-12-26T23:30:00", "今日の絵 12/26");
  const night = made("2026-12-27T23:30:00", "今日の絵 12/27");
  assert.equal(getTask(night.id)!.todayOn, "2026-12-27", "夜に作った物は、その日の旗");
  const early = made("2026-12-28T03:00:00", "今日の絵 12/28");
  assert.equal(early.todayOn, null);
  const res = raiseDailyMarks(at("2026-12-28T04:24:00"));
  assert.deepEqual([...res.keys()], [early.id], "前の日の分は、溜めない");
});

test("人間が外したら、その日は立て直さない。次の日は立てる。付け直した旗は、人間が選んだ物になる", () => {
  clear();
  const t = made("2026-12-27T20:00:00", "体操", { recur: "day" }, "human");
  raiseDailyMarks(at("2026-12-28T04:24:00"));
  assert.equal(isAutoMark(getTask(t.id)!), true);
  setToday(t.id, false, "human", at("2026-12-28T08:00:00"));
  assert.equal(getTask(t.id)!.todayBy, null);
  assert.equal(raiseDailyMarks(at("2026-12-28T08:24:00")).size, 0);
  assert.equal(on(t.id, "2026-12-28"), false);
  setToday(t.id, true, "human", at("2026-12-28T09:00:00"));
  assert.equal(getTask(t.id)!.todayBy, "human");
  assert.equal(raiseDailyMarks(at("2026-12-28T09:24:00")).size, 0, "人間の旗を、自動の旗で上書きしない");
  assert.equal(getTask(t.id)!.todayBy, "human");
  assert.equal(raiseDailyMarks(at("2026-12-29T04:24:00")).size, 1);
  // 毎時の仕事より先に人間が付けた旗も、自動の旗にしない
  const h = made("2026-12-28T02:00:00", "片付け", { recur: "day" }, "human");
  setToday(h.id, true, "human", at("2026-12-28T04:10:00"));
  assert.equal(raiseDailyMarks(at("2026-12-28T04:24:00")).has(h.id), false);
  assert.equal(getTask(h.id)!.todayBy, "human");
  // 先に人間が付けて外した物も、その日は立てない(自動で立てた印が、まだ無い)
  const early = made("2026-12-28T02:00:00", "水やり", { recur: "day" }, "human");
  setToday(early.id, true, "human", at("2026-12-28T04:05:00"));
  setToday(early.id, false, "human", at("2026-12-28T04:10:00"));
  assert.equal(raiseDailyMarks(at("2026-12-28T04:24:00")).has(early.id), false);
  // 自動の旗のまま「入れる」を送ると、人間が選んだ物になる
  setToday(t.id, true, "human", at("2026-12-29T09:00:00"));
  assert.equal(getTask(t.id)!.todayBy, "human");
});

test("並び: 番号 → 人間が付けた旗 → 毎日の物。番号を付けると、人間が選んだ物になる", () => {
  clear();
  const now = at("2026-12-28T08:00:00");
  const d1 = made("2026-12-27T20:00:00", "毎日1", { recur: "day" }, "human");
  const d2 = made("2026-12-27T20:00:00", "毎日2", { recur: "day" }, "human");
  raiseDailyMarks(at("2026-12-28T04:24:00"));
  const h = made("2026-12-27T20:00:00", "手で付けた物", {}, "human");
  setToday(h.id, true, "human", now);
  const names = () => todayTasks(now).map((t) => t.title);
  assert.deepEqual(names(), ["手で付けた物", "毎日1", "毎日2"]);
  toggleTodayNo(d2.id, "human", now);
  assert.deepEqual(names(), ["毎日2", "手で付けた物", "毎日1"]);
  assert.equal(getTask(d2.id)!.todayBy, "human");
  assert.equal(getTask(d1.id)!.todayBy, "auto");
  const f = (id: string, extra = {}) => ({ id, todayOn: "2026-12-28", todayAt: "x", ...extra });
  assert.deepEqual(sortToday([f("a", { todayBy: "auto" }), f("b"), f("c", { todayBy: "auto" })], "2026-12-28").map((t) => t.id), ["b", "a", "c"]);
  assert.deepEqual(themeCounts([{ todayTheme: "work", status: "todo" }, { todayTheme: "work", status: "done", todayBy: "auto" }]), { work: { total: 1, done: 0 } });
});

test("名前ごとに、自動をやめられる。やめると今日の旗も外れ、戻すと今日の分から立つ。人間の旗は動かない", () => {
  clear();
  const now = at("2026-12-28T10:00:00");
  made("2026-12-27T07:00:00", "朝のまとめ 12/27");
  const a = made("2026-12-28T07:00:00", "朝のまとめ 12/28");
  const mine = made("2026-12-28T07:05:00", "朝のまとめ 12/28");
  setToday(mine.id, true, "human", now);
  const b = made("2026-12-27T20:00:00", "体操", { recur: "day" }, "human");
  made("2026-12-27T20:00:00", "平日の点検", { recur: "weekday" }, "human");
  made("2026-12-27T20:00:00", "週の点検", { recur: "week" }, "human");
  made("2026-12-28T07:00:00", "1回だけの物 12/28");
  raiseDailyMarks(now);
  assert.deepEqual(
    dailySeries(now),
    [
      { name: "体操", kind: "recur", on: true },
      { name: "朝のまとめ", kind: "ai", on: true },
      { name: "平日の点検", kind: "recur", on: true },
    ].sort((x, y) => x.name.localeCompare(y.name, "ja"))
  );
  const after = setDailySeries("朝のまとめ", false, now);
  assert.equal(after.find((d) => d.name === "朝のまとめ")!.on, false);
  assert.deepEqual(dailyOff(), ["朝のまとめ"]);
  assert.equal(on(a.id, "2026-12-28"), false, "今日の自動の旗も外す");
  assert.equal(on(mine.id, "2026-12-28"), true, "人間の旗は動かさない");
  assert.equal(on(b.id, "2026-12-28"), true, "ほかの毎日の物は動かさない");
  assert.equal(raiseDailyMarks(at("2026-12-28T10:24:00")).size, 0);
  setDailySeries("朝のまとめ", false, now);
  assert.deepEqual(dailyOff(), ["朝のまとめ"], "2回押しても重ねない");
  setDailySeries("朝のまとめ", true, now);
  assert.deepEqual(dailyOff(), []);
  assert.equal(on(a.id, "2026-12-28"), true, "戻すと、今日の分から立つ");
  // 名前を外した物は、続きが来なくなっても一覧に残る(いつでも戻せる)
  setDailySeries("昔の物", false, now);
  assert.deepEqual(dailySeries(now).find((d) => d.name === "昔の物"), { name: "昔の物", kind: "ai", on: false });
  getDb().run(sql`UPDATE meta SET value = 'こわれた字' WHERE key = 'today.daily-off'`);
  assert.deepEqual(dailyOff(), [], "読めない設定は、外した物なし");
});

test("今夜の順番では、毎日の物を手を動かす物の下に置く。人間が選んだ物にすると、今日やるの点が付く", () => {
  clear();
  const now = at("2026-12-28T17:30:00");
  made("2026-12-27T07:00:00", "朝のまとめ 12/27", { scheduledDate: "2026-12-30" });
  const read = made("2026-12-28T07:00:00", "朝のまとめ 12/28", { dueDate: "2026-12-28", priority: 0 });
  const work = made("2026-12-28T08:00:00", "見積を直す", {}, "human");
  const row = eveningPool(now).ready.find((p) => p.task.id === read.id)!;
  assert.deepEqual([row.today, row.daily], [false, true]);
  assert.equal(eveningPool(now).ready.find((p) => p.task.id === read.id)!.score, 0, "締切が今日でも、点を付けない");
  updateTask(work.id, { priority: 2 }, "human");
  assert.equal(eveningPool(now).ready[0].task.id, work.id);
  toggleTodayNo(read.id, "human", now);
  const top = eveningPool(now).ready[0];
  assert.deepEqual([top.task.id, top.today, top.daily], [read.id, true, false]);
});

test("毎時の仕事が旗を立てる。口は人間だけが使える", async () => {
  clear();
  const t = made("2026-12-27T20:00:00", "体操", { recur: "day" }, "human");
  mock.timers.enable({ apis: ["Date"], now: at("2026-12-28T05:24:00") });
  await runReminderJob();
  assert.equal(on(t.id, "2026-12-28"), true);
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    todayPost(new NextRequest("http://localhost/api/today", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }));
  const got = await (await todayGet(new NextRequest("http://localhost/api/today"))).json();
  assert.deepEqual(got.daily, [{ name: "体操", kind: "recur", on: true }]);
  process.env.API_TOKEN = "daily-1783-route";
  try {
    assert.equal((await post({ daily: { name: "体操", on: false } }, { authorization: "Bearer daily-1783-route", "x-actor-id": "claude-code:news" })).status, 403);
  } finally {
    delete process.env.API_TOKEN;
  }
  assert.deepEqual(dailyOff(), []);
  assert.equal((await post({ daily: { name: "体操", on: "no" } })).status, 400);
  assert.equal((await post({ daily: { name: " ", on: false } })).status, 400);
  const res = await post({ daily: { name: "体操", on: false } });
  assert.deepEqual([res.status, (await res.json()).daily], [200, [{ name: "体操", kind: "recur", on: false }]]);
  assert.equal(on(t.id, "2026-12-28"), false);
});

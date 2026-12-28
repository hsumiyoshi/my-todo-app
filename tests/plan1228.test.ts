/**
 * #1228: 1か月の下書き。開いているタスクを、テーマの枠の空き時間へ、約1か月先まで並べる(アプリが決まりで組む。AI は使わない)。
 * - 日付や時刻の決まった物は動かさない。予定日だけの物はその日に、期限のある物は期限の前に入れる
 * - ほかは、今週の目標 → 今年の目標 → 依存図のやる順
 * - 下書きはタスクを変えない。人間が日ごとに確定した時に、時刻を書く
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../lib/db";
import { completeTask, createTask, getTask, updateTask } from "../lib/tasks";
import { setPrerequisites } from "../lib/deps";
import { saveFrameSettings } from "../lib/frames";
import { setGoal } from "../lib/three/store";
import { goalWeekOf } from "../lib/todayThree";
import { getDay } from "../lib/chat/reads";
import { monthPlan } from "../lib/monthPlanData";
import { saveOrder } from "../lib/evening/order";
import {
  PLAN_DAYS,
  planAddDays,
  planMonth,
  UNPLACED_LABELS,
  whyLabel,
  type PlanBusy,
  type PlanInput,
  type PlanTask,
} from "../lib/monthPlan";
import type { FrameSettings } from "../lib/frameRules";
import { GET as planGet } from "../app/api/plan/route";

const TODAY = "2026-10-25"; // 日曜
const D = (n: number) => planAddDays(TODAY, n);
const h = (hh: number, mm = 0) => hh * 60 + mm;
const EVERY = [0, 1, 2, 3, 4, 5, 6];

/** ロボット 9:00〜12:00、その他 20:00〜21:00(毎日)。家のことは枠なし */
const S: FrameSettings = {
  categories: [
    { id: "robot", name: "ロボット" },
    { id: "home", name: "家のこと" },
    { id: "other", name: "その他" },
  ],
  restId: "other",
  rules: [],
  slots: [
    { id: "r", categoryId: "robot", days: EVERY, start: "09:00", end: "12:00" },
    { id: "o", categoryId: "other", days: EVERY, start: "20:00", end: "21:00" },
  ],
};

let n = 0;
const task = (over: Partial<PlanTask> = {}): PlanTask => {
  n++;
  return {
    id: `t${n}`,
    seq: n,
    title: `T${n}`,
    status: "todo",
    dueDate: null,
    scheduledDate: null,
    priority: null,
    waiting: 0,
    estimateMin: 60,
    categoryId: "robot",
    goal: null,
    ...over,
  };
};
const plan = (tasks: PlanTask[], over: Partial<PlanInput> = {}) => planMonth({ tasks, busy: [], settings: S, today: TODAY, nowMin: 0, ...over });
/** 下書きを [id, 日, 始まり, 終わり, 訳] の並びにする */
const rows = (r: ReturnType<typeof planMonth>) => r.drafts.map((d) => [d.taskId, d.date, d.startMin, d.endMin, d.why]);
const busyAt = (date: string, s: number, e: number): PlanBusy => ({ date, startMin: s, endMin: e });

test("決まった予定(埋まっている時間)とは重ねない。空きのいちばん早い所に入れる", () => {
  const a = task();
  const r = plan([a], { busy: [busyAt(TODAY, h(9), h(10))] });
  assert.deepEqual(rows(r), [[a.id, TODAY, h(10), h(11), "plan"]]);
  // 枠が埋まっていれば、次の日へ
  const b = task();
  assert.deepEqual(rows(plan([b], { busy: [busyAt(TODAY, h(9), h(12))] })), [[b.id, D(1), h(9), h(10), "plan"]]);
  // 組む日の外の予定は数えない(下書きは何も壊さない)
  assert.deepEqual(rows(plan([b], { busy: [busyAt(D(-1), h(9), h(12)), busyAt(D(40), h(9), h(12))] })), [[b.id, TODAY, h(9), h(10), "plan"]]);
});

test("先に入れた下書きも埋まった時間に数える。テーマが違う枠でも、同じ時間には2つ入れない", () => {
  const s: FrameSettings = { ...S, slots: [...S.slots, { id: "h", categoryId: "home", days: EVERY, start: "10:00", end: "11:00" }] };
  const a = task({ estimateMin: 120 });
  const b = task({ categoryId: "home" });
  const r = plan([a, b], { settings: s });
  assert.deepEqual(rows(r), [
    [a.id, TODAY, h(9), h(11), "plan"],
    [b.id, D(1), h(10), h(11), "plan"],
  ]);
});

test("予定日だけある物は、その日にだけ入れる。空きが無ければ「その日の枠に空きが無い」", () => {
  const a = task({ scheduledDate: D(2) });
  assert.deepEqual(rows(plan([a])), [[a.id, D(2), h(9), h(10), "scheduled"]]);
  const full = plan([a], { busy: [busyAt(D(2), h(9), h(12))] });
  assert.deepEqual(full.drafts, [], "ほかの日へは動かさない");
  assert.deepEqual(full.unplaced, [{ taskId: a.id, reason: "date_full" }]);
  // 予定日の物は、ほかの物より先に入れる(番号が後でも)
  const free = task();
  const sched = task({ scheduledDate: TODAY, estimateMin: 180 });
  assert.deepEqual(rows(plan([free, sched])), [
    [sched.id, TODAY, h(9), h(12), "scheduled"],
    [free.id, D(1), h(9), h(10), "plan"],
  ]);
});

test("予定日が過ぎた物(やり残し)は今日に入れる。予定日が組む日より先の物は、まだ組まない", () => {
  const late = task({ scheduledDate: D(-3) });
  const far = task({ scheduledDate: D(PLAN_DAYS) });
  const edge = task({ scheduledDate: D(PLAN_DAYS - 1) });
  const r = plan([late, far, edge]);
  assert.deepEqual(rows(r), [
    [late.id, TODAY, h(9), h(10), "scheduled"],
    [edge.id, D(PLAN_DAYS - 1), h(9), h(10), "scheduled"],
  ]);
  assert.deepEqual(r.unplaced, [], "先の予定日の物は、入らない物にも数えない");
  // 同じ日の予定日の物は、優先度 → 番号の順
  const p3 = task({ scheduledDate: TODAY, priority: 3, estimateMin: 120 });
  const p1 = task({ scheduledDate: TODAY, priority: 1, estimateMin: 120 });
  const r2 = plan([p3, p1]);
  assert.deepEqual(rows(r2), [[p1.id, TODAY, h(9), h(11), "scheduled"]]);
  assert.deepEqual(r2.unplaced, [{ taskId: p3.id, reason: "date_full" }]);
});

test("期限のある物は、期限までのいちばん早い空きに入れる。空きが無ければ「期限までに空きが無い」", () => {
  const a = task({ dueDate: D(3) });
  const busy = [0, 1, 2].map((i) => busyAt(D(i), h(9), h(12)));
  assert.deepEqual(rows(plan([a], { busy })), [[a.id, D(3), h(9), h(10), "due"]], "期限の日にも入れる");
  const r = plan([a], { busy: [...busy, busyAt(D(3), h(9), h(12))] });
  assert.deepEqual(r.drafts, [], "期限より後へは入れない");
  assert.deepEqual(r.unplaced, [{ taskId: a.id, reason: "before_due" }]);
  // 期限が組む日より先なら、1か月に入らない物と言う
  const far = task({ dueDate: D(60) });
  const allBusy = Array.from({ length: PLAN_DAYS }, (_, i) => busyAt(D(i), h(9), h(12)));
  assert.deepEqual(plan([far], { busy: allBusy }).unplaced, [{ taskId: far.id, reason: "month_full" }]);
});

test("期限の早い物から入れる(同じ期限なら優先度 → 番号)", () => {
  const late = task({ dueDate: D(5), estimateMin: 180 });
  const soon = task({ dueDate: D(1), estimateMin: 180 });
  const sameP2 = task({ dueDate: D(9), priority: 2, estimateMin: 180 });
  const sameP0 = task({ dueDate: D(9), priority: 0, estimateMin: 180 });
  assert.deepEqual(rows(plan([late, soon, sameP2, sameP0])), [
    [soon.id, TODAY, h(9), h(12), "due"],
    [late.id, D(1), h(9), h(12), "due"],
    [sameP0.id, D(2), h(9), h(12), "due"],
    [sameP2.id, D(3), h(9), h(12), "due"],
  ]);
});

test("期限を過ぎた物は今日にだけ入れる", () => {
  const over = task({ dueDate: D(-2) });
  assert.deepEqual(rows(plan([over])), [[over.id, TODAY, h(9), h(10), "due"]]);
  const r = plan([over], { busy: [busyAt(TODAY, h(9), h(12))] });
  assert.deepEqual(r.drafts, [], "明日へは送らない");
  assert.deepEqual(r.unplaced, [{ taskId: over.id, reason: "before_due" }]);
});

test("ほかの物: 今週の目標 → 今年の目標 → 依存図のやる順(優先度の高い物 → 待たせている物 → その他)", () => {
  const plain = task({ estimateMin: 180 });
  const blocking = task({ waiting: 2, estimateMin: 180 });
  const p1 = task({ priority: 1, estimateMin: 180 });
  const year = task({ goal: "year", estimateMin: 180 });
  const week = task({ goal: "week", estimateMin: 180 });
  assert.deepEqual(rows(plan([plain, blocking, p1, year, week])), [
    [week.id, TODAY, h(9), h(12), "goal"],
    [year.id, D(1), h(9), h(12), "goal"],
    [p1.id, D(2), h(9), h(12), "plan"],
    [blocking.id, D(3), h(9), h(12), "plan"],
    [plain.id, D(4), h(9), h(12), "plan"],
  ]);
});

test("テーマの枠が無い物は「その他」の枠に入れる。その他の枠も無ければ「テーマの枠が無い」", () => {
  const none = task({ categoryId: null });
  const home = task({ categoryId: "home" });
  assert.deepEqual(rows(plan([none, home])), [
    [none.id, TODAY, h(20), h(21), "plan"],
    [home.id, D(1), h(20), h(21), "plan"],
  ]);
  const noRest: FrameSettings = { ...S, restId: null };
  assert.deepEqual(plan([none, home], { settings: noRest }).unplaced, [
    { taskId: none.id, reason: "no_slot" },
    { taskId: home.id, reason: "no_slot" },
  ]);
  // 消したテーマの枠は使わない
  const gone: FrameSettings = { ...S, slots: [{ id: "x", categoryId: "deleted", days: EVERY, start: "09:00", end: "12:00" }] };
  assert.deepEqual(plan([task({ categoryId: "deleted" })], { settings: gone }).unplaced.map((u) => u.reason), ["no_slot"]);
});

test("そのテーマのどの枠より長い物は「長すぎて枠に入らない」。続く枠はまとめて1つの枠と見る", () => {
  const long = task({ estimateMin: 181 });
  assert.deepEqual(plan([long]).unplaced, [{ taskId: long.id, reason: "too_long" }]);
  const joined: FrameSettings = {
    ...S,
    slots: [
      { id: "a", categoryId: "robot", days: EVERY, start: "09:00", end: "10:00" },
      { id: "b", categoryId: "robot", days: EVERY, start: "10:00", end: "11:30" },
    ],
  };
  const two = task({ estimateMin: 150 });
  assert.deepEqual(rows(plan([two], { settings: joined })), [[two.id, TODAY, h(9), h(11, 30), "plan"]]);
  // 見積もりの無い物は60分
  const blank = task({ estimateMin: null });
  assert.deepEqual(rows(plan([blank])), [[blank.id, TODAY, h(9), h(10), "plan"]]);
});

test("作業中は今日にだけ入れる(先の日に時刻を置くと作業中が解ける。#275)", () => {
  const doing = task({ status: "doing" });
  assert.deepEqual(rows(plan([doing])), [[doing.id, TODAY, h(9), h(10), "plan"]]);
  const full = [busyAt(TODAY, h(9), h(12))];
  assert.deepEqual(plan([doing], { busy: full }).unplaced, [{ taskId: doing.id, reason: "month_full" }], "今日が埋まっていても、明日へは送らない");
  const due = task({ status: "doing", dueDate: D(5) });
  assert.deepEqual(plan([due], { busy: full }).unplaced, [{ taskId: due.id, reason: "before_due" }]);
  const sched = task({ status: "doing", scheduledDate: D(2) });
  assert.deepEqual(plan([sched]).unplaced, [{ taskId: sched.id, reason: "date_full" }]);
});

test("始まりは15分刻みに切り上げる。今日は今の時刻より前に置かない(ほかの日は枠の始まりから)", () => {
  const a = task();
  assert.deepEqual(rows(plan([a], { busy: [busyAt(TODAY, h(9), h(9, 10))] })), [[a.id, TODAY, h(9, 15), h(10, 15), "plan"]]);
  assert.deepEqual(rows(plan([a], { nowMin: h(9, 50) })), [[a.id, TODAY, h(10), h(11), "plan"]]);
  assert.deepEqual(rows(plan([a], { nowMin: h(9, 45) })), [[a.id, TODAY, h(9, 45), h(10, 45), "plan"]]);
  assert.deepEqual(rows(plan([a], { nowMin: h(11, 1) })), [[a.id, D(1), h(9), h(10), "plan"]], "今日の枠が残り少なければ明日");
  // 枠が15分刻みでない時も、始まりは切り上げる
  const odd: FrameSettings = { ...S, slots: [{ id: "r", categoryId: "robot", days: EVERY, start: "09:05", end: "10:30" }] };
  assert.deepEqual(rows(plan([a], { settings: odd })), [[a.id, TODAY, h(9, 15), h(10, 15), "plan"]]);
});

test("曜日の枠: その曜日に枠の無い日には入れない", () => {
  // 日曜(TODAY)の次の水曜だけ
  const wed: FrameSettings = { ...S, slots: [{ id: "w", categoryId: "robot", days: [3], start: "09:00", end: "10:00" }] };
  const a = task();
  assert.deepEqual(rows(plan([a], { settings: wed })), [[a.id, D(3), h(9), h(10), "plan"]]);
  const sched = task({ scheduledDate: D(1) });
  assert.deepEqual(plan([sched], { settings: wed }).unplaced, [{ taskId: sched.id, reason: "date_full" }]);
});

test("組む日数の外には入れない。入らない物は「1か月の枠に入らない」", () => {
  const list = [task({ estimateMin: 180 }), task({ estimateMin: 180 }), task({ estimateMin: 180 })];
  const r = plan(list, { days: 2 });
  assert.deepEqual(rows(r), [
    [list[0].id, TODAY, h(9), h(12), "plan"],
    [list[1].id, D(1), h(9), h(12), "plan"],
  ]);
  assert.deepEqual(r.unplaced, [{ taskId: list[2].id, reason: "month_full" }]);
  // 既定は30日
  const many = Array.from({ length: PLAN_DAYS + 1 }, () => task({ estimateMin: 180 }));
  const all = plan(many);
  assert.equal(all.drafts.length, PLAN_DAYS);
  assert.equal(all.drafts[all.drafts.length - 1].date, D(PLAN_DAYS - 1));
  assert.deepEqual(all.unplaced.map((u) => u.reason), ["month_full"]);
});

test("同じ入力からは、いつも同じ下書き(入力の並びに左右されない)", () => {
  const list = [
    task({ dueDate: D(4), priority: 2 }),
    task({ scheduledDate: D(1) }),
    task({ goal: "week" }),
    task({ categoryId: null }),
    task({ estimateMin: 45, waiting: 1 }),
    task({ seq: null, id: "zz" }),
    task({ seq: null, id: "aa" }),
    task({ status: "doing" }),
  ];
  const busy = [busyAt(TODAY, h(9, 30), h(10)), busyAt(D(1), h(20), h(20, 30))];
  const a = plan(list, { busy, nowMin: h(8, 20) });
  const b = plan([...list].reverse(), { busy: [...busy].reverse(), nowMin: h(8, 20) });
  assert.deepEqual(a, b);
  assert.deepEqual(plan(list, { busy, nowMin: h(8, 20) }), a);
  // 番号の無い物は id の順
  const ids = a.drafts.map((d) => d.taskId);
  assert.ok(ids.indexOf("aa") < ids.indexOf("zz") || a.drafts.find((d) => d.taskId === "aa")!.date < a.drafts.find((d) => d.taskId === "zz")!.date);
});

test("札の言葉: 下書きの訳と、入らない訳", () => {
  assert.equal(whyLabel("evening", { dueDate: null }), "今夜の順番");
  assert.equal(whyLabel("scheduled", { dueDate: null }), "予定日");
  assert.equal(whyLabel("due", { dueDate: "2026-12-12" }), "期限 12/12");
  assert.equal(whyLabel("goal", { dueDate: null, goal: "week" }), "今週の目標");
  assert.equal(whyLabel("goal", { dueDate: null, goal: "year" }), "今年の目標");
  assert.equal(whyLabel("plan", { dueDate: null }), "計画");
  assert.deepEqual(UNPLACED_LABELS, {
    date_full: "その日の枠に空きが無い",
    before_due: "期限までに空きが無い",
    month_full: "1か月の枠に入らない",
    too_long: "長すぎて枠に入らない",
    no_slot: "テーマの枠が無い",
    today_full: "今日の枠に空きが無い",
    waiting_other: "相手の返事を待っている",
    reply_ai: "AI に答えると進む",
  });
});

// ---- 台帳から組む(lib/monthPlanData.ts)・受け口・受付 ----

const DB_TODAY = "2031-03-02"; // 日曜
const DD = (k: number) => planAddDays(DB_TODAY, k);
const DB_S = {
  categories: [
    { id: "robot", name: "ロボット" },
    { id: "other", name: "その他" },
  ],
  restId: "other",
  rules: [
    { kind: "plan", value: "計画1228", categoryId: "robot" },
    { kind: "plan", value: "週目標1228", categoryId: "robot" },
    { kind: "plan", value: "年目標1228", categoryId: "robot" },
  ],
  slots: [
    { id: "r", categoryId: "robot", days: EVERY, start: "09:00", end: "11:00" },
    { id: "o", categoryId: "other", days: EVERY, start: "20:00", end: "21:00" },
  ],
};
const reset = () => {
  const db = getDb();
  db.run(sql`DELETE FROM task_deps`);
  db.run(sql`DELETE FROM goals`);
  db.run(sql`DELETE FROM tasks`);
  db.run(sql`DELETE FROM meta WHERE key = 'frames.settings'`);
  saveFrameSettings(DB_S);
};
const mk = (title: string, extra: Record<string, unknown> = {}) => createTask({ title, status: "todo", assigneeType: "human", ...extra }, "human");
const byTitle = (p: ReturnType<typeof monthPlan>) => Object.fromEntries(p.drafts.map((d) => [d.title, [d.date, d.startMin, d.endMin, d.why]]));

test("台帳から組む: 候補は自分の Todo と作業中。待ち・AI担当・報告を選ぶ番・Backlog・前提待ち・先の時刻のある物は入れない", () => {
  reset();
  const a = mk("【計画1228】段1");
  mk("P1228 待ち相手のある物", { waitingFor: "税理士" });
  mk("P1228 AI担当", { assigneeType: "ai" });
  // AI の報告を選ぶのは人間の番(作業中)だが、人間が手を動かす時間ではない
  const ai = "ai:claude-code:p1228";
  const report = mk("【計画1228】AIの報告", { assigneeType: "ai", assigneeId: "claude-code:p1228" });
  updateTask(report.id, { status: "doing" }, ai);
  completeTask(report.id, "何の話か: 試しの報告です。あなたの分は、ありません", ai);
  mk("P1228 寝かせた物", { status: "backlog" });
  const pre = mk("【計画1228】前提");
  const after = mk("【計画1228】前提の後");
  setPrerequisites(after.id, [pre.id], "human");
  const fixed = mk("P1228 決まった予定", { timeBlockStart: `${DD(1)}T20:00:00`, timeBlockEnd: `${DD(1)}T20:30:00` });
  const leftover = mk("P1228 やり残し", { timeBlockStart: `${DD(-2)}T20:00:00`, timeBlockEnd: `${DD(-2)}T21:00:00` });
  const p = monthPlan(DB_TODAY, h(8));
  // 前提(ほかを待たせている物)が、やる順で先
  assert.deepEqual(byTitle(p), {
    "【計画1228】前提": [DB_TODAY, h(9), h(10), "plan"],
    "【計画1228】段1": [DB_TODAY, h(10), h(11), "plan"],
    "P1228 やり残し": [DB_TODAY, h(20), h(21), "scheduled"],
  });
  assert.equal(p.today, DB_TODAY);
  assert.equal(p.days, PLAN_DAYS);
  assert.deepEqual(p.unplaced, []);
  // 画面に出す項目を添える
  const d = p.drafts.find((x) => x.taskId === a.id)!;
  assert.deepEqual([d.seq, d.title, d.categoryId, d.dueDate, d.scheduledDate, d.goal], [a.seq, a.title, "robot", null, null, null]);
  // 下書きはタスクを変えない
  assert.equal(getTask(a.id)!.timeBlockStart, null);
  assert.equal(getTask(fixed.id)!.timeBlockStart, `${DD(1)}T20:00:00`);
  assert.equal(getTask(leftover.id)!.timeBlockStart, `${DD(-2)}T20:00:00`);
});

test("今夜の順番(#1759): 今日の 20:00〜23:45 に、枠によらず上から入れる。予定とは重ねず、順番は入れ替えない", () => {
  const T = (id: string, extra: Partial<PlanTask> = {}): PlanTask => ({ id, seq: null, title: id, status: "todo", dueDate: null, scheduledDate: null, priority: null, waiting: 0, estimateMin: null, categoryId: null, goal: null, ...extra });
  const settings = { ...DB_S, restId: null } as unknown as FrameSettings;
  const plan = (tonight: { id: string; minutes: number }[], over: Partial<PlanInput> = {}) =>
    planMonth({ tasks: ["a", "b", "c", "d"].map((id) => T(id)), busy: [{ date: DB_TODAY, startMin: h(21), endMin: h(22) }], settings, today: DB_TODAY, nowMin: h(18), days: 2, tonight, ...over });
  const p = plan([{ id: "b", minutes: 60 }, { id: "a", minutes: 30 }, { id: "c", minutes: 90 }, { id: "d", minutes: 45 }, { id: "x", minutes: 5 }]);
  assert.deepEqual(p.drafts.map((d) => [d.taskId, d.date, d.startMin, d.endMin, d.why]), [
    ["b", DB_TODAY, h(20), h(21), "evening"],
    ["a", DB_TODAY, h(22), h(22) + 30, "evening"],
    ["d", DB_TODAY, h(22) + 30, h(23) + 15, "evening"],
  ]);
  assert.deepEqual(p.unplaced, [{ taskId: "c", reason: "no_slot" }], "入らない物は、ふつうの決まりで入れ直す");
  assert.deepEqual(plan([{ id: "a", minutes: 30 }], { nowMin: h(22) + 50 }).drafts.map((d) => [d.startMin, d.endMin]), [[h(23), h(23) + 30]], "今より前に置かない");
  assert.deepEqual(plan([{ id: "a", minutes: 30 }], { nowMin: h(23) + 20 }).drafts, [], "23:45 を越えない");
});

test("台帳から組む(#1759): AI の担当でも、人間の手が要る物は今日の候補に。外した物は、日付が近い物だけ訳を添える", () => {
  reset();
  for (const t of ["evening_items", "evening_orders"]) getDb().run(sql.raw(`DELETE FROM ${t}`));
  const ai = "ai:claude-code:p1228";
  const rep = (title: string, extra: Record<string, unknown> = {}) => {
    const t = mk(title, { assigneeType: "ai", assigneeId: "claude-code:p1228", ...extra });
    updateTask(t.id, { status: "doing" }, ai);
    completeTask(t.id, "何の話か: 試しの報告です。あなたの分は、ありません", ai);
    return t;
  };
  const steps = rep("【計画1228】手順のある物", { steps: ["開く"] });
  const judged = rep("【計画1228】秘書が見分けた物");
  const later = rep("【計画1228】先の日の物", { steps: ["開く"], scheduledDate: DD(3) });
  const only = rep("【計画1228】選ぶだけの物", { dueDate: DD(3) });
  rep("【計画1228】日付の無い、選ぶだけの物");
  const shop = mk("【計画1228】店の返事待ち", { waitingFor: "店", dueDate: DD(5) });
  saveOrder([{ taskId: judged.id, kind: "hands", minutes: 45 }], { runId: null, note: null }, new Date(2031, 2, 1, 17));
  const p = monthPlan(DB_TODAY, h(8));
  assert.deepEqual(new Set(p.drafts.map((d) => d.taskId)), new Set([steps.id, judged.id]));
  assert.ok(p.drafts.every((d) => d.date === DB_TODAY), "AI の担当の物は、今日にだけ入れる");
  assert.ok(!p.unplaced.some((u) => u.taskId === later.id), "先の日の物は、その日になってから");
  assert.deepEqual(new Map(p.unplaced.map((u) => [u.taskId, u.reason])), new Map([[only.id, "reply_ai"], [shop.id, "waiting_other"]]));
  // 今日の順番があれば、その順で夜へ入れる
  saveOrder([{ taskId: steps.id, kind: "hands", minutes: 30 }, { taskId: judged.id, kind: "think", minutes: 45 }], { runId: null, note: null }, new Date(2031, 2, 2, 17));
  const q = monthPlan(DB_TODAY, h(18));
  assert.deepEqual(q.drafts.map((d) => [d.taskId, d.startMin, d.endMin, d.why]), [[steps.id, h(20), h(20) + 30, "evening"]], "考えが要る物は、手を動かす時間に入れない");
  // 済んだ物と「今夜はやらない」にした物は、今夜の並びに置かない
  for (const state of ["done", "later"]) {
    getDb().run(sql`UPDATE evening_items SET state = ${state} WHERE day = ${DB_TODAY}`);
    assert.ok(!monthPlan(DB_TODAY, h(18)).drafts.some((d) => d.why === "evening"), state);
  }
  getDb().run(sql`UPDATE evening_items SET state = NULL`);
  // 枠に入らない時の訳
  const full = monthPlan(DB_TODAY, h(23) + 50);
  assert.deepEqual(full.unplaced.find((u) => u.taskId === steps.id)?.reason, "today_full");
  for (const t of ["evening_items", "evening_orders"]) getDb().run(sql.raw(`DELETE FROM ${t}`));
});

test("台帳から組む: 時刻のある予定は担当を問わず埋まった時間。済んだ物は数えない。時刻のある繰り返しの先の回も数える", () => {
  reset();
  mk("P1228 AIの予定", { assigneeType: "ai", timeBlockStart: `${DB_TODAY}T09:00:00`, timeBlockEnd: `${DB_TODAY}T09:30:00` });
  const done = mk("P1228 済んだ予定", { timeBlockStart: `${DB_TODAY}T09:30:00`, timeBlockEnd: `${DB_TODAY}T10:00:00` });
  updateTask(done.id, { status: "done" }, "human");
  // 毎日 10:00〜10:30 の繰り返し(今の回は今日。明日からの回が先の回)
  mk("P1228 毎日の予定", { recur: "day", scheduledDate: DB_TODAY, timeBlockStart: `${DB_TODAY}T10:00:00`, timeBlockEnd: `${DB_TODAY}T10:30:00` });
  mk("【計画1228】長い段", { estimateMin: 60 });
  mk("【計画1228】短い段", { estimateMin: 30 });
  const wide = mk("【計画1228】90分の段", { estimateMin: 90 });
  const p = monthPlan(DB_TODAY, 0);
  assert.deepEqual(byTitle(p), {
    "【計画1228】長い段": [DD(1), h(9), h(10), "plan"],
    "【計画1228】短い段": [DB_TODAY, h(9, 30), h(10), "plan"],
  });
  // 先の回が毎日 10:00〜10:30 を埋めるので、9:00〜11:00 の枠に90分の段は入らない
  assert.deepEqual(p.unplaced.map((u) => [u.taskId, u.reason]), [[wide.id, "month_full"]]);
});

/** 決まった節目を1つ置く */
const milestone = (key: string, taskId: string, due: string) =>
  getDb().run(sql`INSERT INTO plan_miles (id, plan_key, state, pos, text, due, first_due, fixed, task_ids, fixed_ids, created_by, created_at)
    VALUES (${`m-${taskId}`}, ${key}, 'on', 0, '週の節目', ${due}, ${due}, 0, ${JSON.stringify([taskId])}, '[]', 'ai:test', '2026-01-01')`);

test("台帳から組む: 今週・今年の目標につながる物を先に。期限と予定日の札を添える", () => {
  reset();
  const plain = mk("【計画1228】ふつうの段", { estimateMin: 120 });
  const yearTask = mk("【年目標1228】段", { estimateMin: 120 });
  // 今週に当たる節目の段(#1776)。節目は、段が2つ以上ある計画にだけ決められる
  const weekTask = mk("【週目標1228】段", { estimateMin: 120 });
  mk("【週目標1228】後の段", { scheduledDate: DD(200) });
  milestone("label:週目標1228", weekTask.id, DB_TODAY);
  setGoal({ kind: "year", period: DB_TODAY.slice(0, 4), category: "other", text: "年の目標", taskId: yearTask.id });
  const due = mk("P1228 期限の物", { dueDate: DD(3) });
  const p = monthPlan(DB_TODAY, 0);
  assert.deepEqual(byTitle(p), {
    "【週目標1228】段": [DB_TODAY, h(9), h(11), "goal"],
    "P1228 期限の物": [DB_TODAY, h(20), h(21), "due"],
    "【年目標1228】段": [DD(1), h(9), h(11), "goal"],
    "【計画1228】ふつうの段": [DD(2), h(9), h(11), "plan"],
  });
  assert.deepEqual(
    p.drafts.map((d) => [d.taskId, d.goal, d.dueDate]),
    [
      [weekTask.id, "week", null],
      [due.id, null, DD(3)],
      [yearTask.id, "year", null],
      [plain.id, null, null],
    ]
  );
});

test("台帳から組む: 入らない物に、訳と画面に出す項目を添える", () => {
  reset();
  const long = mk("【計画1228】長すぎる段", { estimateMin: 150, dueDate: DD(9) });
  const p = monthPlan(DB_TODAY, 0);
  assert.deepEqual(p.unplaced, [
    { taskId: long.id, reason: "too_long", seq: long.seq, title: long.title, categoryId: "robot", dueDate: DD(9), scheduledDate: null, goal: null },
  ]);
});

test("受け口 GET /api/plan: 鍵が要る。today・now・days を確かめる。読むだけ", async () => {
  reset();
  const t = mk("【計画1228】受け口の段");
  process.env.API_TOKEN = "plan-1228-route";
  process.env.APP_PASSWORD = "pw-1228";
  try {
    const call = async (query: string, headers: Record<string, string> = { authorization: "Bearer plan-1228-route" }) => {
      const res = await planGet(new NextRequest(`http://localhost/api/plan${query}`, { headers }));
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    assert.equal((await call(`?today=${DB_TODAY}&now=08:00`, {})).status, 401);
    const ok = await call(`?today=${DB_TODAY}&now=09:20&days=3`);
    assert.equal(ok.status, 200);
    assert.deepEqual(Object.keys(ok.body).sort(), ["days", "drafts", "today", "unplaced"]);
    assert.equal(ok.body.days, 3);
    assert.deepEqual(ok.body.drafts, [
      { taskId: t.id, date: DB_TODAY, startMin: h(9, 30), endMin: h(10, 30), why: "plan", seq: t.seq, title: t.title, categoryId: "robot", dueDate: null, scheduledDate: null, goal: null },
    ]);
    assert.equal((await call(`?today=${DB_TODAY}&now=08:00`)).body.days, PLAN_DAYS, "days の既定は30");
    for (const bad of ["?today=2031-3-2&now=08:00", "?today=2031-02-30&now=08:00", "?today=x&now=08:00", `?today=${DB_TODAY}&now=24:00`, `?today=${DB_TODAY}&now=8:00`, `?today=${DB_TODAY}&now=08:00&days=0`, `?today=${DB_TODAY}&now=08:00&days=32`, `?today=${DB_TODAY}&now=08:00&days=1.5`, `?today=${DB_TODAY}&now=08:00&days=abc`]) {
      const r = await call(bad);
      assert.equal(r.status, 400, bad);
      assert.match(String(r.body.error), /today|now|days/, bad);
    }
    assert.equal((await call(`?today=${DB_TODAY}&now=08:00&days=31`)).status, 200, "31日までは受ける");
    assert.equal(getTask(t.id)!.timeBlockStart, null, "読むだけ");
  } finally {
    delete process.env.API_TOKEN;
    delete process.env.APP_PASSWORD;
  }
});

test("受付の get_day: その日の下書きを、案であると断って添える。今日から30日の外の日には添えない", () => {
  reset();
  const t = mk("【計画1228】受付の段", { dueDate: DD(2) });
  // 日本時間の 2031-03-02 08:00(サーバーの時刻帯によらない)
  const now = Date.parse("2031-03-01T23:00:00Z");
  const out = getDay({ date: DB_TODAY }, now).split("\n");
  const at = out.indexOf("下書き(アプリが組んだ案。人間が確定するまで、タスクは変わりません):");
  assert.ok(at > 0, out.join("\n"));
  assert.equal(out[at + 1], `下書き 09:00〜10:00 #${t.seq} 【計画1228】受付の段(期限 3/4)`);
  // その日に日付の無い下書きは、ほかの日には出ない
  assert.ok(!getDay({ date: DD(1) }, now).includes("下書き"));
  // 今の時刻より前には置かない(日本時間の 10:00 → 10:00 から)
  assert.ok(getDay({ date: DB_TODAY }, Date.parse("2031-03-02T01:00:00Z")).includes(`下書き 10:00〜11:00 #${t.seq}`));
  // 過ぎた日と、30日より先の日には組まない
  assert.ok(!getDay({ date: DD(-1) }, now).includes("下書き"));
  const far = mk("P1228 先の予定日", { scheduledDate: DD(PLAN_DAYS) });
  assert.ok(!getDay({ date: DD(PLAN_DAYS) }, now).includes("下書き"), getDay({ date: DD(PLAN_DAYS) }, now));
  void far;
});

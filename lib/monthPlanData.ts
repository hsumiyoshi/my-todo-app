import { and, eq, gte, inArray, lt, lte, notInArray, or, sql } from "drizzle-orm";
import { getDb } from "./db";
import { tasks } from "./schema";
import { frameTasks, getFrameSettings } from "./frames";
import { projectRecurrences } from "./tasks";
import { listGoals } from "./three/store";
import { linksGoal } from "./todayThree";
import { weekMileTasks } from "./milestones";
import { FILL_DEFAULT_MIN } from "./fillGaps";
import { latestKinds, orderItems } from "./evening/order";
import { PLAN_DAYS, planAddDays, planMonth, type MonthPlan, type PlanBusy, type PlanTask, type PlanTaskInfo, type PlanUnplaced } from "./monthPlan";

/**
 * 1か月の下書き(#1228)の、台帳の側。候補・埋まっている時間・目標を集め、lib/monthPlan.ts の planMonth で組む。
 * 読むだけで、タスクは変えない。「今日」と「今の時刻」は、見ている人の時計で決まるので、呼ぶ側が渡す
 */

/** 手順があるか(手順は文字の配列の JSON。空なら null か []) */
const hasSteps = (steps: string | null) => !!steps && steps !== "[]";
const minutesOf = (local: string) => Number(local.slice(11, 13)) * 60 + Number(local.slice(14, 16));

/**
 * 埋まっている時間。組む日に時刻のある、済んでいない・片付けていないタスク(担当を問わない)と、
 * 時刻のある繰り返しの先の回(#473。components/projected.ts と同じ決まりで時刻を写す)。
 * 終わりの無い物・終わりが別の日の物は、60分と数える(#346 の busyOf と同じ)
 */
function busyBetween(today: string, last: string): PlanBusy[] {
  const rows = getDb()
    .select({ timeBlockStart: tasks.timeBlockStart, timeBlockEnd: tasks.timeBlockEnd })
    .from(tasks)
    .where(and(notInArray(tasks.status, ["done", "archived"]), gte(tasks.timeBlockStart, today), lt(tasks.timeBlockStart, planAddDays(last, 1)))!)
    .all();
  const span = (start: string, end: string | null): PlanBusy => {
    const date = start.slice(0, 10);
    const s = minutesOf(start);
    const e = end?.startsWith(date) ? minutesOf(end) : s + FILL_DEFAULT_MIN;
    return { date, startMin: s, endMin: Math.max(e, s) };
  };
  const out = rows.map((r) => span(r.timeBlockStart!, r.timeBlockEnd));
  for (const { task, dates } of projectRecurrences(today, last, today)) {
    const base = task.scheduledDate ?? task.dueDate ?? task.timeBlockStart?.slice(0, 10) ?? null;
    if (!base || !task.timeBlockStart || task.timeBlockStart.slice(0, 10) !== base) continue;
    const endSameDay = !!task.timeBlockEnd && task.timeBlockEnd.slice(0, 10) === base;
    for (const date of dates) {
      out.push(span(`${date}${task.timeBlockStart.slice(10)}`, endSameDay ? `${date}${task.timeBlockEnd!.slice(10)}` : null));
    }
  }
  return out;
}

/** 相手の返事を待っている、日付が last までの物。あなたの番ではないので frameTasks には入らない。訳を添えて出す(#1759) */
function waitingOthers(last: string) {
  return getDb()
    .select({ id: tasks.id, seq: tasks.seq, title: tasks.title, dueDate: tasks.dueDate, scheduledDate: tasks.scheduledDate, timeBlockStart: tasks.timeBlockStart })
    .from(tasks)
    .where(
      and(
        inArray(tasks.status, ["todo", "doing", "waiting"]),
        eq(tasks.assigneeType, "human"),
        sql`trim(coalesce(${tasks.waitingFor}, '')) <> ''`,
        or(lte(tasks.dueDate, last), lte(tasks.scheduledDate, last))
      )
    )
    .orderBy(tasks.seq)
    .all()
    .filter((t) => !t.timeBlockStart);
}

/**
 * 1か月の下書き。today は YYYY-MM-DD、nowMin は今の時刻(0時からの分)。
 * 候補は、テーマの枠の列と同じ「あなたの番」のタスク(frameTasks)のうち、Todo と作業中の物。
 * AI の担当でも、報告を受け取った後に人間の手が要る物(手順があるか、秘書が今夜の順番で「手を動かす」と見分けた物)は、
 * 今日の候補に入れる(#1759。担当だけを見て、夜にやる物を落としていた)。次の物は入れない。
 * - 他者待ち(待ち相手のある物)と、AI に答えるだけの物。人間が手を動かす時間ではない。日付が近い物は、訳を添えて返す
 * - 今日か先の日に時刻のある物。決まった予定なので動かさない(埋まっている時間に数える)
 * 過ぎた日に時刻があって、まだ済んでいない物(やり残し)は候補にする
 */
export function monthPlan(today: string, nowMin: number, days = PLAN_DAYS): MonthPlan {
  const settings = getFrameSettings();
  const last = planAddDays(today, days - 1);
  const open = frameTasks(settings);
  const extra = new Map(
    open.length === 0
      ? []
      : getDb()
          .select({ id: tasks.id, waitingFor: tasks.waitingFor, estimateMin: tasks.estimateMin, assigneeType: tasks.assigneeType, steps: tasks.steps })
          .from(tasks)
          .where(inArray(tasks.id, open.map((t) => t.id)))
          .all()
          .map((r) => [r.id, r])
  );
  // 今週の目標は、計画の節目から出る(#1776)。今週に当たる節目の段を、先に置く
  const weekTasks = weekMileTasks(today);
  const yearGoals = listGoals("year", today.slice(0, 4));
  const info = new Map<string, PlanTaskInfo>();
  const candidates: PlanTask[] = [];
  const left: PlanUnplaced[] = [];
  const kinds = latestKinds();
  for (const t of open) {
    const row = extra.get(t.id);
    if (!row) continue;
    if (t.timeBlockStart && t.timeBlockStart.slice(0, 10) >= today) continue;
    const goal = weekTasks.has(t.id) ? "week" : linksGoal(t, yearGoals) ? "year" : null;
    info.set(t.id, { seq: t.seq, title: t.title, categoryId: t.categoryId, dueDate: t.dueDate, scheduledDate: t.scheduledDate, goal });
    const near = [t.dueDate, t.scheduledDate].some((d) => !!d && d.slice(0, 10) <= last);
    const ai = row.assigneeType === "ai";
    const hands = !ai || (kinds.has(t.id) ? kinds.get(t.id) === "hands" : hasSteps(row.steps));
    if (row.waitingFor?.trim()) continue;
    if (!hands || (t.status !== "todo" && t.status !== "doing")) {
      if (near) left.push({ taskId: t.id, reason: "reply_ai" });
      continue;
    }
    // 予定日が先の、AI の担当の物は、その日になってから組む(先の日には置けない)
    if (ai && t.scheduledDate && t.scheduledDate.slice(0, 10) > today) continue;
    candidates.push({
      id: t.id,
      seq: t.seq,
      title: t.title,
      status: t.status,
      ...(ai ? { todayOnly: true } : {}),
      dueDate: t.dueDate,
      scheduledDate: t.scheduledDate,
      priority: t.priority,
      waiting: t.waiting,
      estimateMin: row.estimateMin,
      categoryId: t.categoryId,
      goal,
    });
  }
  for (const t of waitingOthers(last)) {
    info.set(t.id, { seq: t.seq, title: t.title, categoryId: null, dueDate: t.dueDate, scheduledDate: t.scheduledDate, goal: null });
    left.push({ taskId: t.id, reason: "waiting_other" });
  }
  const tonight = orderItems(today)
    .filter((i) => i.kind === "hands" && (i.state === null || i.state === "running"))
    .map((i) => ({ id: i.taskId, minutes: i.minutes }));
  const { drafts, unplaced } = planMonth({ tasks: candidates, busy: busyBetween(today, last), settings, tonight, today, nowMin, days });
  return {
    today,
    days,
    drafts: drafts.map((d) => ({ ...d, ...info.get(d.taskId)! })),
    unplaced: [...unplaced, ...left].map((u) => ({ ...u, ...info.get(u.taskId)! })),
  };
}

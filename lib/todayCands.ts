import { and, eq, inArray, ne, sql } from "drizzle-orm";
import type { Actor } from "./auth";
import { asideItems } from "./aside";
import { stallReport } from "./chief/stallReport";
import type { StallItemView } from "./chief/stallRules";
import { dailySeries } from "./dailyMark";
import { calendarDay, isAutoMark, isDailyRecur, seriesName, shiftDay } from "./dailyMarkRules";
import { getDb } from "./db";
import { openPrerequisiteMap } from "./deps";
import { isWaitingOn } from "./place";
import { tasks } from "./schema";
import { ValidationError } from "./tasks";
import { CARRY_DAYS, candHours, carriedWhy, daysFrom, dueWhy, pickCands, waitIsNear, waitWhy, type TodayCand, type TodayCands } from "./todayCandRules";
import { todayKey } from "./todayMarkRules";

/**
 * 今日やるの候補(#1781)を集める。決まりは lib/todayCandRules.ts。
 * 出すのは、人間が今日、自分で動かせる物だけ。AI の担当・答えや報告を待つ物・前のタスクが済んでいない物・予定日が先の物は出さない
 */

type Row = typeof tasks.$inferSelect;

/**
 * 相手を待っている日数(#1781)。待つ相手を書いた日から数える。待ちでない物は入らない。
 * 更新の日時で数えると、AI がメモを足しただけで0日に戻る
 */
export function waitDays(now = new Date()): Map<string, number> {
  const db = getDb();
  const rows = db
    .select({ id: tasks.id, status: tasks.status, waitingFor: tasks.waitingFor, createdAt: tasks.createdAt })
    .from(tasks)
    .where(sql`${tasks.status} = 'todo' AND trim(coalesce(${tasks.waitingFor}, '')) <> ''`)
    .all()
    .filter(isWaitingOn);
  if (!rows.length) return new Map();
  const set = new Map(
    db
      .all<{ id: string; at: string }>(
        sql`SELECT task_id AS id, MAX(created_at) AS at FROM activity_log
          WHERE task_id IN (${sql.join(rows.map((r) => sql`${r.id}`), sql`, `)})
            AND ((action = 'update' AND detail LIKE '%"waitingFor"%') OR (action = 'status_change' AND detail LIKE '%"to":"waiting_ext"%'))
          GROUP BY task_id`
      )
      .map((r) => [r.id, r.at])
  );
  const today = calendarDay(now);
  return new Map(rows.map((r) => [r.id, Math.max(0, daysFrom(calendarDay(new Date(set.get(r.id) ?? r.createdAt)), today))]));
}

/** 一覧のタスクに、相手を待っている日数(waitDays)を添える。待ちでない物と、今日待ち始めた物には付けない */
export function withWaitDays<T extends { id: string }>(list: T[], now = new Date()): (T & { waitDays?: number })[] {
  const map = waitDays(now);
  return map.size ? list.map((t) => (map.get(t.id) ? { ...t, waitDays: map.get(t.id) } : t)) : list;
}

const byDue = (a: Row, b: Row) => (a.dueDate ?? "").localeCompare(b.dueDate ?? "") || (a.priority ?? 9) - (b.priority ?? 9) || (a.seq ?? 0) - (b.seq ?? 0);

/** 今の候補。20時から朝4時までは null(「今夜の順番」が同じ場所に出る) */
export function todayCands(now = new Date()): TodayCands | null {
  if (!candHours(now)) return null;
  const day = todayKey(now);
  const morning = stallReport(now);
  const report = morning?.items ?? [];
  const open = new Map<string, StallItemView>(report.filter((it) => !it.outcome).map((it) => [it.taskId, it]));
  const rows = getDb()
    .select()
    .from(tasks)
    .where(inArray(tasks.status, ["inbox", "backlog", "todo", "doing", "waiting"]))
    .all()
    .filter((t) => t.todayOn !== day && t.todaySkip !== day);
  const aside = asideItems(rows.map((t) => t.id), now.getTime());
  const blocked = openPrerequisiteMap();
  const waits = waitDays(now);
  // 毎日の物(#1783)は、自動で旗が立つ。読まなかった日の分と、人間が自動をやめた物を、締切を過ぎた物として出し直さない
  const daily = new Set(dailySeries(now).filter((d) => d.kind === "ai").map((d) => d.name));

  const carried: Row[] = [];
  const due: Row[] = [];
  const stuck: { t: Row; why: string }[] = [];
  for (const t of rows) {
    if (aside.has(t.id)) continue;
    const stall = open.get(t.id);
    const mine = t.assigneeType !== "ai" && !t.talk && t.status !== "waiting" && !t.reportedAt;
    const ready = mine && !blocked.has(t.id) && !isDailyRecur(t.recur, day) && !daily.has(seriesName(t.title) ?? "");
    if (ready && isWaitingOn(t)) {
      if (waitIsNear(waits.get(t.id) ?? 0, t.dueDate, day)) stuck.push({ t, why: waitWhy(waits.get(t.id) ?? 0, t.dueDate!, day) });
    } else if (ready && t.todayOn && t.todayOn < day && t.todayOn >= shiftDay(day, -CARRY_DAYS) && !isAutoMark(t) && (t.scheduledDate ?? day) <= day) carried.push(t);
    else if (ready && t.dueDate && t.dueDate <= day) due.push(t);
    else if (stall) stuck.push({ t, why: stall.facts });
  }
  // どの訳でも、秘書が選んだ朝の報告の物を先に出す
  const rank = new Map(report.map((it, i) => [it.taskId, i]));
  const reported = (a: Row, b: Row) => (rank.get(a.id) ?? report.length) - (rank.get(b.id) ?? report.length);
  carried.sort((a, b) => b.todayOn!.localeCompare(a.todayOn!) || (a.todayNo ?? 99) - (b.todayNo ?? 99) || (a.todayAt ?? "").localeCompare(b.todayAt ?? ""));
  due.sort((a, b) => reported(a, b) || byDue(a, b));
  stuck.sort((a, b) => reported(a.t, b.t) || byDue(a.t, b.t));
  const view = (kind: TodayCand["kind"], t: Row, why: string): TodayCand => ({ id: t.id, seq: t.seq, title: t.title, kind, why, stall: open.get(t.id) ?? null });
  const kinds = [
    carried.map((t) => view("carried", t, carriedWhy(t.todayOn!))),
    due.map((t) => view("due", t, dueWhy(t.dueDate!, day))),
    stuck.map(({ t, why }) => view("stuck", t, why)),
  ];
  return {
    items: pickCands(kinds),
    total: kinds.reduce((n, k) => n + k.length, 0),
    answered: report.filter((it) => it.outcome && it.outcome !== "closed"),
    note: morning?.note ?? null,
  };
}

/** 「きょうは出さない」。次の朝4時まで、候補に出さない。旗と同じく、タスクの更新に数えない */
export function skipCand(id: string, on: boolean, actor: Actor, now = new Date()): boolean {
  if (actor !== "human") throw new ValidationError("今日やるの候補を選ぶのは、人間だけです");
  const res = getDb()
    .update(tasks)
    .set({ todaySkip: on ? todayKey(now) : null })
    .where(and(eq(tasks.id, id), ne(tasks.status, "archived")))
    .run();
  return res.changes > 0;
}

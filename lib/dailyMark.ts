import { and, eq, gte, inArray, isNotNull, isNull, like, ne, sql } from "drizzle-orm";
import { getDb } from "./db";
import { tasks } from "./schema";
import { isWaitingOn } from "./place";
import { calendarDay, DAILY_BACK_DAYS, isDailyRecur, isDailyRun, seriesName, shiftDay, type DailySeries } from "./dailyMarkRules";
import { EVENING_FROM_MIN } from "./evening/rules";
import { todayKey } from "./todayMarkRules";

/**
 * 毎日の物(#1783)に、今日やるの旗を自動で立てる。決まりは lib/dailyMarkRules.ts。
 * - 毎時の仕事(lib/reminderJob.ts)が、朝4時の後に立てる。昼に作った物は、作った時に立てる(lib/tasks.ts の createTask)
 * - 立てた物には today_by = auto を残す。人間が付けた旗と見分け、下に分けて出す
 * - その日に立てた事と、人間が外した事は today_auto(日)に残す。その日は、もう立てない
 * - 前の日に作った物には立てない。読めなかった日の分は、飛ばす。ただし、前の晩(20時の後)に届いて旗が付いたままの物は、次の朝も残す(#1834)
 * - 人間が外した名前は meta に持つ。タスクの更新に数えない(旗と同じ)
 */

const OFF_KEY = "today.daily-off";
/** 旗を立てる置き場。Backlog(いつかやる)と、答えを待つ物には立てない */
const OPEN = ["inbox", "todo", "doing"];

type Row = typeof tasks.$inferSelect;
type Mark = Pick<Row, "todayOn" | "todayAt" | "todayNo" | "todayNote" | "todayBy" | "todayAuto">;

/** 自動で旗を立てない名前 */
export function dailyOff(): string[] {
  const raw = getDb().get<{ value: string } | undefined>(sql`SELECT value FROM meta WHERE key = ${OFF_KEY}`)?.value;
  try {
    const v = JSON.parse(raw ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** AI が作って人間に渡した物の、名前ごとの作った日(from 日から) */
function madeDays(from: string): Map<string, Set<string>> {
  const rows = getDb()
    .select({ title: tasks.title, createdAt: tasks.createdAt })
    .from(tasks)
    .where(and(gte(tasks.createdAt, new Date(`${from}T00:00:00`).toISOString()), like(tasks.createdBy, "ai:%"), ne(tasks.assigneeType, "ai")))
    .all();
  const out = new Map<string, Set<string>>();
  for (const r of rows) {
    const name = seriesName(r.title);
    if (name) out.set(name, (out.get(name) ?? new Set()).add(calendarDay(new Date(r.createdAt))));
  }
  return out;
}

const recurName = (title: string) => seriesName(title) ?? title.normalize("NFKC").trim();

/** 前の晩に届き、前の日の旗が付いたままの物か。人間が旗を外した物は入らない */
function isLastNight(row: Row, day: string): boolean {
  const at = new Date(row.createdAt);
  const eve = shiftDay(day, -1);
  return calendarDay(at) === eve && at.getHours() * 60 >= EVENING_FROM_MIN && row.todayOn === eve;
}

/** 開いている人間の担当の物で、毎日の物に当たる物と、その名前 */
function dailyRows(day: string, id?: string): { row: Row; name: string }[] {
  const rows = getDb()
    .select()
    .from(tasks)
    .where(
      and(
        inArray(tasks.status, OPEN),
        ne(tasks.assigneeType, "ai"),
        isNull(tasks.reportedAt),
        id ? eq(tasks.id, id) : undefined
      )
    )
    .all()
    .filter((r) => !isWaitingOn(r) && (r.scheduledDate ?? day).slice(0, 10) <= day);
  let made: Map<string, Set<string>> | undefined;
  return rows.flatMap((row) => {
    if (isDailyRecur(row.recur, day)) return [{ row, name: recurName(row.title) }];
    const name = seriesName(row.title);
    const born = calendarDay(new Date(row.createdAt));
    if (!name || !row.createdBy.startsWith("ai:") || (born !== day && !isLastNight(row, day))) return [];
    made ??= madeDays(shiftDay(day, -DAILY_BACK_DAYS - 1));
    const days = [...(made.get(name) ?? [])];
    // 今日の分がもう届いていれば、前の晩の分は立てない
    if (born !== day && days.includes(day)) return [];
    return days.some((d) => d < born && d >= shiftDay(born, -DAILY_BACK_DAYS)) ? [{ row, name }] : [];
  });
}

/**
 * 毎日の物に旗を立てる。立てた物の、旗の欄を返す。id を渡すと、そのタスクだけを見る(作った時)。
 * 0時〜4時は立てない。今日やるの日はまだ前の日で、4時に外れてしまう
 */
export function raiseDailyMarks(now = new Date(), id?: string): Map<string, Mark> {
  const day = todayKey(now);
  const out = new Map<string, Mark>();
  if (calendarDay(now) !== day) return out;
  const off = new Set(dailyOff());
  for (const { row, name } of dailyRows(day, id)) {
    if (off.has(name) || row.todayOn === day || row.todayAuto === day) continue;
    const mark: Mark = { todayOn: day, todayAt: now.toISOString(), todayNo: null, todayNote: null, todayBy: "auto", todayAuto: day };
    getDb().update(tasks).set(mark).where(eq(tasks.id, row.id)).run();
    out.set(row.id, mark);
  }
  return out;
}

/** 毎日の物の一覧。今ある物と、人間が外した名前 */
export function dailySeries(now = new Date()): DailySeries[] {
  const day = todayKey(now);
  const off = new Set(dailyOff());
  const out = new Map<string, DailySeries>();
  for (const [name, days] of madeDays(shiftDay(day, -2 * DAILY_BACK_DAYS))) if (isDailyRun(days)) out.set(name, { name, kind: "ai", on: !off.has(name) });
  const recur = getDb()
    .select({ title: tasks.title, recur: tasks.recur })
    .from(tasks)
    .where(and(inArray(tasks.status, OPEN), ne(tasks.assigneeType, "ai"), isNotNull(tasks.recur)))
    .all();
  // 平日の物は、休みの日にも一覧に出す
  const week = Array.from({ length: 7 }, (_, i) => shiftDay(day, i));
  for (const r of recur) if (week.some((d) => isDailyRecur(r.recur, d))) out.set(recurName(r.title), { name: recurName(r.title), kind: "recur", on: !off.has(recurName(r.title)) });
  for (const name of off) if (!out.has(name)) out.set(name, { name, kind: "ai", on: false });
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name, "ja"));
}

/**
 * 名前ごとに、自動で旗を立てるかを変える。やめると、今日の自動の旗も外す。戻すと、今日の分から立てる。
 * 人間が自分で付けた旗は動かさない
 */
export function setDailySeries(name: string, on: boolean, now = new Date()): DailySeries[] {
  const db = getDb();
  const day = todayKey(now);
  db.transaction(() => {
    const off = dailyOff().filter((n) => n !== name);
    if (!on) off.push(name);
    db.run(sql`INSERT INTO meta (key, value) VALUES (${OFF_KEY}, ${JSON.stringify(off)}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
    if (on) return void raiseDailyMarks(now);
    const marked = db.select().from(tasks).where(and(eq(tasks.todayOn, day), eq(tasks.todayBy, "auto"))).all();
    const ids = marked.filter((r) => recurName(r.title) === name).map((r) => r.id);
    if (ids.length) db.update(tasks).set({ todayOn: null, todayAt: null, todayBy: null, todayAuto: null }).where(inArray(tasks.id, ids)).run();
  });
  return dailySeries(now);
}

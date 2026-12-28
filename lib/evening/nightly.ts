import { and, gte, inArray, like, ne } from "drizzle-orm";
import { getDb } from "../db";
import { questions, tasks } from "../schema";
import { calendarDay, DAILY_BACK_DAYS, seriesName, shiftDay } from "../dailyMarkRules";
import { EVENING_FROM_MIN, type EveningLast } from "./rules";

/**
 * 夜に届く、毎日の物(#1759)。今夜の順番の最後に置く。
 * 人間は、夜の締めに読む物を 23:45 までに見たかったのに、届いた事に気づかなかった。
 * 名前は決め打ちしない。AI が毎日のように作って人間に渡す物(#1783 の seriesName)のうち、前の回が20時より後に届いた物とする。
 * まだ届いていない夜も、場所だけを先に出す(待てばよい事が分かる)
 */
export function nightlyLast(now = new Date()): EveningLast[] {
  const day = calendarDay(now);
  const rows = getDb()
    .select({ id: tasks.id, seq: tasks.seq, title: tasks.title, status: tasks.status, createdAt: tasks.createdAt })
    .from(tasks)
    .where(and(gte(tasks.createdAt, new Date(`${shiftDay(day, -DAILY_BACK_DAYS)}T00:00:00`).toISOString()), like(tasks.createdBy, "ai:%"), ne(tasks.assigneeType, "ai")))
    .orderBy(tasks.createdAt)
    .all();
  const series = new Map<string, { before?: (typeof rows)[number]; today?: (typeof rows)[number] }>();
  for (const r of rows) {
    const name = seriesName(r.title);
    if (!name) continue;
    const s = series.get(name) ?? {};
    s[calendarDay(new Date(r.createdAt)) === day ? "today" : "before"] = r;
    series.set(name, s);
  }
  const out: EveningLast[] = [];
  for (const [name, { before, today }] of series) {
    if (!before) continue;
    const at = new Date(before.createdAt);
    if (at.getHours() * 60 + at.getMinutes() < EVENING_FROM_MIN) continue;
    const asked = today ? getDb().select({ answeredAt: questions.answeredAt }).from(questions).where(inArray(questions.taskId, [today.id])).all() : [];
    const open = today?.status === "waiting";
    out.push({
      name,
      task: today ? { taskId: today.id, seq: today.seq, title: today.title } : null,
      before: { yesterday: calendarDay(at) === shiftDay(day, -1), time: `${at.getHours()}:${String(at.getMinutes()).padStart(2, "0")}` },
      ask: open,
      // 答えた後は、人間の担当のまま開いて残る事がある。答えが付いていれば、読んだ物と見る
      read: !!today && (["done", "archived"].includes(today.status) || (!open && asked.some((q) => q.answeredAt))),
    });
  }
  return out;
}

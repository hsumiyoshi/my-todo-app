import { and, eq, gte } from "drizzle-orm";
import { calendarDay, shiftDay } from "./dailyMarkRules";
import { getDb } from "./db";
import { chosenSeq } from "./nextDayRules";
import { questions, tasks } from "./schema";
import { setToday, TODAY_CLOSED_STATUSES } from "./todayMark";
import { todayKey } from "./todayMarkRules";

/**
 * 前の晩に選んだタスクを、次の朝、今日やる(#1477)に入れる(#1834)。
 * AI が「明日やる物を1つ選ぶ」質問を next_day つきで出し、人間が選んだ選択肢に #番号 があれば、そのタスクに旗を立てる。
 * - 対象は、質問を出した日の次の日。日は、今日やると同じに朝4時で区切る
 * - 毎時の仕事(lib/reminderJob.ts)が朝4時の後に立てる。朝になってから答えた時は、その場で立てる(lib/questions.ts)
 * - 人間が選んだ物なので、毎日の物(#1783)と違い、人間が付けた旗と同じに扱う
 * - その日に1度立てたら、もう立てない(today_auto)。人間が外した物は、戻らない
 * - 秘書が代わりに選んだ答えと、自由に書いた答えでは、立てない
 */
export function raiseNextDay(now = new Date()): string[] {
  const day = todayKey(now);
  // 0時〜4時は、今日やるの日がまだ前の日。4時に外れてしまう
  if (calendarDay(now) !== day) return [];
  const db = getDb();
  return db.transaction(() => {
    const from = new Date(now.getTime() - 3 * 86_400_000).toISOString();
    const rows = db
      .select({ answer: questions.answer, options: questions.options, createdAt: questions.createdAt })
      .from(questions)
      .where(and(eq(questions.nextDay, true), eq(questions.answeredBy, "human"), gte(questions.createdAt, from)))
      .all();
    const out: string[] = [];
    for (const q of rows) {
      if (shiftDay(todayKey(new Date(q.createdAt)), 1) !== day) continue;
      const seq = chosenSeq(q.answer ?? "", JSON.parse(q.options ?? "[]") as string[]);
      const task = seq ? db.select().from(tasks).where(eq(tasks.seq, seq)).get() : undefined;
      if (!task || TODAY_CLOSED_STATUSES.includes(task.status) || task.todayAuto === day) continue;
      setToday(task.id, true, "human", now);
      db.update(tasks).set({ todayAuto: day }).where(eq(tasks.id, task.id)).run();
      out.push(task.id);
    }
    return out;
  });
}

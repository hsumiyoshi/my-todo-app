/**
 * Claude アプリの AI が、ふつうの道具(update_task など)で人間のタスクを変えた時に、秘書の窓のカードへ載せる(#1825)。
 * 声用の道具(live_do)が見えない時も、変えた物が見えて、1回で戻せるようにする。
 * AI が変えた物の記録(lib/aiChangeLog.ts)と一緒に、同じ書き込みの中で呼ぶ。戻すのは lib/live/acts.ts
 */
import { sql } from "drizzle-orm";
import { describeAiChange } from "../aiChangeText";
import { seriesName } from "../dailyMarkRules";
import { getDb } from "../db";
import { isAppActor } from "./app";
import { talkNow } from "./talks";

export type AppChangeKind = "task_add" | "task_change" | "task_delete";
export interface AppChange {
  kind: AppChangeKind;
  actor: string;
  taskId: string;
  seq?: number | null;
  title: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
}

/** 毎日作る物を見分けるために、何日前まで見るか */
const ROUTINE_DAYS = 3;

/** 足した物のうち、前の日までに同じ AI が同じ名前(題名から日付を抜いた形)で作っていた物。時刻で動く毎日の仕事で、会話ではないので載せない */
function isRoutine(c: AppChange, now: Date): boolean {
  if (c.kind !== "task_add") return false;
  const name = seriesName(c.title);
  if (!name) return false;
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const from = new Date(midnight.getTime() - ROUTINE_DAYS * 86_400_000).toISOString();
  return getDb()
    .all<{ title: string | null }>(sql`SELECT title FROM ai_changes WHERE kind = 'task_add' AND actor = ${c.actor} AND at >= ${from} AND at < ${midnight.toISOString()}`)
    .some((r) => seriesName(r.title ?? "") === name);
}

/** 戻す時に使う前の値。消した物は戻せない */
const undoOf = (c: AppChange) => (c.kind === "task_add" ? { add: true } : c.kind === "task_change" ? { change: { before: c.before ?? {}, after: c.after ?? {} } } : { none: true });

export function noteAppChange(c: AppChange, now = new Date()): void {
  if (!isAppActor(c.actor) || isRoutine(c, now)) return;
  const talk = talkNow(c.actor, now);
  getDb().run(sql`INSERT INTO live_acts (talk_id, at, kind, task_id, text, said, undo)
    VALUES (${talk.id}, ${now.toISOString()}, ${c.kind}, ${c.taskId}, ${describeAiChange(c)}, '', ${JSON.stringify(undoOf(c))})`);
}

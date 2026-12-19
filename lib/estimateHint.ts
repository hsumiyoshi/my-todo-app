import { and, desc, eq, gte, ne, or } from "drizzle-orm";
import { getDb } from "./db";
import { pickEstimate, type EstimateHint } from "./estimateHintRules";
import { tasks } from "./schema";

/**
 * 見積りの案(#1539)を、台帳のタスクから出す。決まりは lib/estimateHintRules.ts。
 * - 案を出すのは、見積りが無く、まだ終わっていないタスクだけ
 * - 元にするのは、同じ担い手(人間か AI か)のタスク。人間の仕事と AI の仕事では、長さの桁が違う
 * - 終えたタスクは、1年以内に終えた物だけ見る(暮らしの長さは、年で変わる)
 * - 案は出すだけで、台帳には書かない。付けるのは、人間が画面で押した時だけ
 */

/** 終えたタスクを見る期間(日) */
export const DONE_LOOKBACK_DAYS = 365;
/** 1回に読むタスクの上限(新しい順) */
const POOL_LIMIT = 3000;

export function estimateHintFor(id: string, now: Date = new Date()): EstimateHint | null {
  const db = getDb();
  const task = db.select().from(tasks).where(eq(tasks.id, id)).get();
  if (!task) return null;
  if (task.estimateMin !== null || task.status === "done" || task.status === "archived") return null;
  const since = new Date(now.getTime() - DONE_LOOKBACK_DAYS * 86_400_000).toISOString();
  const pool = db
    .select({
      id: tasks.id,
      seq: tasks.seq,
      title: tasks.title,
      status: tasks.status,
      project: tasks.project,
      actualMin: tasks.actualMin,
      estimateMin: tasks.estimateMin,
      timeBlockStart: tasks.timeBlockStart,
      timeBlockEnd: tasks.timeBlockEnd,
    })
    .from(tasks)
    .where(
      and(
        ne(tasks.id, id),
        eq(tasks.assigneeType, task.assigneeType),
        ne(tasks.status, "archived"),
        or(ne(tasks.status, "done"), gte(tasks.completedAt, since))
      )
    )
    .orderBy(desc(tasks.updatedAt))
    .limit(POOL_LIMIT)
    .all();
  return pickEstimate(task.title, task.project, pool);
}

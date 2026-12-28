import { and, eq, like } from "drizzle-orm";
import { getDb } from "./db";
import { activityLog } from "./schema";

/**
 * 30日たって消した、添えた物の最後の番号(#1794)。消した時の知らせ(履歴)に書いておく。
 * 番号を1から振り直すと、前のコメントの「from=1 から読む」が、後から添えた別の物を指す
 */
export type PurgeMark = "filesUpTo" | "photosUpTo";

export function purgedUpTo(taskId: string, mark: PurgeMark): number {
  const rows = getDb().select({ detail: activityLog.detail }).from(activityLog).where(and(eq(activityLog.taskId, taskId), like(activityLog.detail, `%"${mark}":%`))).all();
  return Math.max(0, ...rows.map((r) => Number((JSON.parse(r.detail ?? "{}") as Record<string, unknown>)[mark]) || 0));
}

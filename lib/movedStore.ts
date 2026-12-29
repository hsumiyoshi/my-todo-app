/**
 * 「最後に動いた」(#1831)を、タスクの行に書く・夜の間だけ伏せる。何を数えるかの決まりは lib/moved.ts
 */
import { eq, sql } from "drizzle-orm";
import { getDb } from "./db";
import { nextMoved, readDetail, type Moved, type MovedLog } from "./moved";
import { tasks } from "./schema";

/** 記録を1つ書いた後に、「最後に動いた」を新しくする。数えない記録(自動の処理・「読みました」など)では、何もしない */
export function noteMoved(taskId: string, log: MovedLog): void {
  const db = getDb();
  const cur = db.select({ at: tasks.movedAt, by: tasks.movedBy, what: tasks.movedWhat }).from(tasks).where(eq(tasks.id, taskId)).get();
  if (!cur) return;
  const prev = cur.at && cur.by ? { at: cur.at, by: cur.by, what: cur.what ?? "" } : null;
  const next = nextMoved(prev, log);
  if (next === prev || next === null) return;
  db.update(tasks).set({ movedAt: next.at, movedBy: next.by, movedWhat: next.what }).where(eq(tasks.id, taskId)).run();
}

/** from より後に AI が書いた分を除いた「最後に動いた」。夜の間、預かっている報告や質問が来た事を、一覧で知らせないため(#1748) */
export function movedBefore(taskId: string, from: string): Moved | null {
  const rows = getDb().all<{ actor: string; action: string; detail: string | null; at: string }>(
    sql`SELECT actor, action, detail, created_at AS at FROM activity_log WHERE task_id = ${taskId} AND NOT (actor LIKE 'ai:%' AND created_at >= ${from}) ORDER BY created_at, id`
  );
  return rows.reduce<Moved | null>((m, r) => nextMoved(m, { ...r, detail: readDetail(r.detail) }), null);
}

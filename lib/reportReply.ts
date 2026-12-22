import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { pendingExtras } from "./clone/outcome";
import { composeReply, readDecisions, withExtras, type Decision, type Pick } from "./reportDecisions";
import { ValidationError } from "./tasks";

/**
 * 報告の「決める事」(#1625)を読み、押した物から返事の文を作る。
 * 選択肢は報告の記録(activity_log の kind=report)に一緒に残っている。画面が送るのは番号だけで、文はここで作る
 */

/** タスクの最新の報告に付いた「決める事」。無ければ [] */
export function latestDecisions(taskId: string): Decision[] {
  const r = getDb().get<{ detail: string }>(
    sql`SELECT detail FROM activity_log WHERE task_id = ${taskId} AND action = 'comment' AND json_valid(detail) AND json_extract(detail, '$.kind') = 'report'
      ORDER BY created_at DESC, id DESC LIMIT 1`
  );
  if (!r) return [];
  return readDecisions((JSON.parse(r.detail) as { decisions?: unknown }).decisions);
}

/**
 * 押した物を、AI へ渡す返事の文にする。
 * reportedAt は、画面が見ていた報告の時刻。別の端末で返した後に AI がまた報告していると、同じ番号が別の意味になるので、
 * 今の報告と違えば断る
 */
export function replyFromPicks(taskId: string, body: { picks?: unknown; note?: unknown; reportedAt?: unknown }): { text: string; picks: Pick[] } {
  const now = getDb().get<{ at: string | null }>(sql`SELECT reported_at AS at FROM tasks WHERE id = ${taskId}`);
  if (typeof body.reportedAt !== "string" || body.reportedAt !== now?.at) {
    throw new ValidationError("報告が新しくなっています。読み直して、もう一度選んでください");
  }
  // 秘書が足した選択肢(#1625 の2つ目の段)も選べる
  const made = composeReply(withExtras(latestDecisions(taskId), pendingExtras(taskId, body.reportedAt)), body.picks, body.note);
  if ("error" in made) throw new ValidationError(made.error);
  return { text: made.text, picks: body.picks as Pick[] };
}

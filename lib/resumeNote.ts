import { eq, sql } from "drizzle-orm";
import type { Actor } from "./auth";
import { getDb } from "./db";
import { cleanResumeNote } from "./resumeNoteRules";
import { tasks } from "./schema";
import { toApi, ValidationError } from "./tasks";
import type { Task } from "./tasks";

/**
 * タスクのしおり(#1122 の B)。「次にやる事」の1行を、タスクごとに持つ。
 * - 人間は、作業中のタスクを閉じる時と、窓の一番上の欄から書く
 * - AI は、数日触られていない人間のタスクに、コメントと報告から「どこまで・次は何」を1行で書く
 * - 人間が書いたしおりは、AI では書き換えない(人間の言葉を AI の要約で上書きしない)
 * - しおりを書いても、タスクの更新の時刻は変えない(計画の「最後に動いた」を、しおりで進めない)
 */

/** これだけ触られていない人間のタスクに、AI がしおりを書く */
export const IDLE_DAYS_FOR_NOTE = 3;
/** AI に渡す候補の数 */
const CANDIDATES_MAX = 10;

export function setResumeNote(id: string, text: unknown, actor: Actor, now: Date = new Date()): Task | null {
  const cleaned = cleanResumeNote(text);
  if ("error" in cleaned) throw new ValidationError(cleaned.error);
  const db = getDb();
  const existing = db.select().from(tasks).where(eq(tasks.id, id)).get();
  if (!existing) return null;
  if (actor !== "human" && existing.resumeNoteBy === "human" && existing.resumeNote) {
    throw new ValidationError("人間が書いたしおりは、AI では書き換えられません");
  }
  db.update(tasks)
    .set(
      cleaned.note
        ? { resumeNote: cleaned.note, resumeNoteAt: now.toISOString(), resumeNoteBy: actor }
        : { resumeNote: null, resumeNoteAt: null, resumeNoteBy: null }
    )
    .where(eq(tasks.id, id))
    .run();
  return toApi(db.select().from(tasks).where(eq(tasks.id, id)).get()!);
}

// 「触られていない」は、更新の時刻とコメントの時刻の両方で見る(33回目。コメントでは更新の時刻が動かず、
// 人間がコメントした翌日でも「3日触られていない」として候補に出た)
const candidateWhere = (since: string) => sql`
  t.assignee_type = 'human' AND t.status IN ('todo', 'doing', 'waiting', 'backlog') AND t.talk IS NULL
  AND t.updated_at <= ${since}
  AND NOT EXISTS (SELECT 1 FROM activity_log c WHERE c.task_id = t.id AND c.action = 'comment' AND c.created_at > ${since})
  AND (t.resume_note IS NULL OR (t.resume_note_by != 'human' AND t.resume_note_at < t.updated_at))
  AND EXISTS (SELECT 1 FROM activity_log a WHERE a.task_id = t.id AND a.action = 'comment')`;

/**
 * AI がしおりを書く候補の数を、持ち場(project)ごとに数える(start_session に出す。中身は出さない)。
 * 候補: 人間の担当で済んでいない・3日以上触られていない・コメントがある・しおりが無いか、AI のしおりがタスクの更新より古い
 */
export function resumeNoteCounts(now: Date = new Date()): Record<string, number> {
  const since = new Date(now.getTime() - IDLE_DAYS_FOR_NOTE * 86_400_000).toISOString();
  const rows = getDb().all<{ project: string | null; n: number }>(
    sql`SELECT t.project AS project, count(*) AS n FROM tasks t WHERE ${candidateWhere(since)} GROUP BY t.project`
  );
  const out: Record<string, number> = {};
  for (const r of rows) out[r.project ?? "(持ち場なし)"] = r.n;
  return out;
}

/** 持ち場ごとの候補(新しく止まった順)。AI はこれを読み、get_briefing で中身を読んでから、しおりを書く */
export function resumeNoteCandidates(project: string, now: Date = new Date()): { id: string; seq: number | null; title: string; updatedAt: string; resumeNote: string | null }[] {
  const since = new Date(now.getTime() - IDLE_DAYS_FOR_NOTE * 86_400_000).toISOString();
  const inProject = project === "(持ち場なし)" ? sql`t.project IS NULL` : sql`t.project = ${project}`;
  return getDb()
    .all<{ id: string; seq: number | null; title: string; updated_at: string; resume_note: string | null }>(
      sql`SELECT t.id, t.seq, t.title, t.updated_at, t.resume_note FROM tasks t WHERE ${candidateWhere(since)} AND ${inProject}
          ORDER BY t.updated_at DESC LIMIT ${CANDIDATES_MAX}`
    )
    .map((r) => ({ id: r.id, seq: r.seq, title: r.title, updatedAt: r.updated_at, resumeNote: r.resume_note }));
}

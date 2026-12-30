import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { fromHuman, textForAi } from "./pen";

/**
 * AI がタスクの人間のコメントを読んだ時刻(#879)。
 * 事業AI は #868 で、人間のコメントの16秒後に、読まずに別の件のコメントを書いた。
 * AI のコメントは人間への返事として数えるので、人間のコメントは未応答の欄から消え、約30分気づかれなかった。
 * MCP の add_comment は、最後に読んだ後に届いた人間のコメントがあれば断り、そのコメントを返す。
 * 読んだとするのは、get_task・get_briefing を呼んだ時と、start_session がそのタスクの人間の発言を返した時
 */

export function markRead(taskIds: string[], actor: string, at: Date = new Date()): void {
  if (!actor.startsWith("ai:")) return;
  const iso = at.toISOString();
  const db = getDb();
  for (const id of new Set(taskIds)) {
    db.run(
      sql`INSERT INTO ai_reads (task_id, actor, at) VALUES (${id}, ${actor}, ${iso})
          ON CONFLICT(task_id, actor) DO UPDATE SET at = excluded.at WHERE excluded.at > ai_reads.at`
    );
  }
}

export function lastRead(taskId: string, actor: string): string | null {
  return getDb().get<{ at: string }>(sql`SELECT at FROM ai_reads WHERE task_id = ${taskId} AND actor = ${actor}`)?.at ?? null;
}

export interface UnreadComment {
  at: string;
  text: string;
}

/**
 * 最後に読んだ後で、かつ自分が最後に書いた後に届いた、人間のふつうのコメント(古い順)。
 * 回答・差し戻しは、それぞれの欄(answered・rejected)で届けるので数えない
 */
export function unreadHumanComments(taskId: string, actor: string): UnreadComment[] {
  const db = getDb();
  const read = lastRead(taskId, actor) ?? "";
  const mine =
    db
      .all<{ createdAt: string; detail: string | null }>(
        sql`SELECT created_at AS createdAt, detail FROM activity_log
            WHERE task_id = ${taskId} AND actor = ${actor} AND action = 'comment'
            ORDER BY created_at DESC, id DESC LIMIT 20`
      )
      .find((r) => kindOf(r.detail) !== "note")?.createdAt ?? "";
  const since = read > mine ? read : mine;
  return db
    .all<{ createdAt: string; detail: string | null; actor: string }>(
      sql`SELECT created_at AS createdAt, detail, actor FROM activity_log
          WHERE task_id = ${taskId} AND (actor = 'human' OR actor LIKE 'ai:%') AND action = 'comment' AND created_at > ${since}
          ORDER BY created_at, id`
    )
    .filter((r) => fromHuman(r.actor, r.detail) && kindOf(r.detail) === undefined)
    .map((r) => ({ at: r.createdAt, text: textForAi(r.detail) }));
}

function parse(detail: string | null): { kind?: string } {
  try {
    return JSON.parse(detail ?? "{}") ?? {};
  } catch {
    return {};
  }
}
const kindOf = (detail: string | null) => parse(detail).kind;

const MAX_SHOWN = 5;
const MAX_LEN = 300;
const jst = (iso: string) =>
  new Date(iso).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** add_comment を断る時の文。届いたコメントを、そのまま読める形で添える */
export function unreadMessage(list: UnreadComment[]): string {
  const shown = list.slice(-MAX_SHOWN).map((c) => `- ${jst(c.at)}「${c.text.length > MAX_LEN ? `${c.text.slice(0, MAX_LEN)}…` : c.text}」`);
  const more = list.length > MAX_SHOWN ? `\n(ほかに古い物が${list.length - MAX_SHOWN}件。get_task で読めます)` : "";
  return (
    "コメントは書いていません。最後に読んだ後に、人間のコメントが届いています(#879)。" +
    "下を読んで、答えも含めて、もう一度 add_comment してください。" +
    "別の件だけを書くと、人間のコメントに答えた事になり、未応答の欄から消えます。\n" +
    shown.join("\n") +
    more
  );
}

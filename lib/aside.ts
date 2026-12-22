/**
 * AI の画面の「あとで」(#998)。待つしかないやり取りを、1行にしまう。
 *
 * 人間は「AI とはやり取りを続けるが、待ちが要り、今はやり取りしない」物が、開いたまま並んで見にくいと書いた。
 * 待つ物をタスクにする「待ちにする」(#460)ほどではない、数時間から数日の短い待ちに使う。
 *
 * - しまうのも戻すのも人間だけ(あなたの番を自分で後回しにする操作のため。AI の鍵は断る)
 * - 戻るのは、しまった後に AI か人間が書いた時(コメント・報告・質問・回答)と、次の朝(7時)
 *   - AI が書いた中身を見落とさないように。人間が書いたら、もう待っていないので
 *   - 次の朝に戻すのは、しまったまま忘れないため(#119 では、文で書いただけの待ちが10日見落とされた)
 * - しまった間は、あなたの番の数(サイドバー・ホーム・メニュー)に入れない
 * - 印は ai_aside の1行(しまった時刻)だけ。戻った後も行は残るが、効かない(しまい直すと時刻を書き換える)
 */
import { sql } from "drizzle-orm";
import type { Actor } from "./auth";
import { getDb } from "./db";
import { getTask, ValidationError, type Task } from "./tasks";

/** 次の朝の時刻。朝のリマインド(lib/reminderJob.ts の DIGEST_HOUR)と同じ7時にする */
export const ASIDE_MORNING_HOUR = 7;

const CLOSED = ["done", "archived"];

/** しまった時刻の次の朝(7時)。7時より前にしまった物はその日の7時、7時以降は次の日の7時 */
export function asideUntil(at: string): string {
  const d = new Date(at);
  const m = new Date(d);
  m.setHours(ASIDE_MORNING_HOUR, 0, 0, 0);
  if (m.getTime() <= d.getTime()) m.setDate(m.getDate() + 1);
  return m.toISOString();
}

/**
 * しまっている物。次の朝より前で、しまった後に誰も書いていない物だけを返す。
 * 書いた = system 以外のコメント(報告・回答・続けての依頼を含む)か、新しい質問
 */
export function asideItems(ids: string[], now = Date.now()): Map<string, { at: string; until: string }> {
  const out = new Map<string, { at: string; until: string }>();
  if (ids.length === 0) return out;
  const db = getDb();
  const rows = db.all<{ task_id: string; at: string }>(sql`SELECT task_id, at FROM ai_aside WHERE task_id IN (${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `
  )})`);
  for (const r of rows) {
    const until = asideUntil(r.at);
    if (now >= new Date(until).getTime()) continue;
    const said =
      db.get<{ n: number }>(
        sql`SELECT 1 AS n FROM activity_log WHERE task_id = ${r.task_id} AND action = 'comment' AND actor <> 'system' AND created_at > ${r.at} LIMIT 1`
      ) ?? db.get<{ n: number }>(sql`SELECT 1 AS n FROM questions WHERE task_id = ${r.task_id} AND created_at > ${r.at} LIMIT 1`);
    if (said) continue;
    out.set(r.task_id, { at: r.at, until });
  }
  return out;
}

/** 「あとで」にしまう。終わったタスクはしまえない */
export function setAside(taskId: string, actor: Actor, now = Date.now()): { task: Task; until: string } | null {
  if (actor !== "human") throw new ValidationError("「あとで」にしまうのは人間だけです");
  const task = getTask(taskId);
  if (!task) return null;
  if (CLOSED.includes(task.status)) throw new ValidationError("終わったタスクは「あとで」にしまえません");
  const at = new Date(now).toISOString();
  getDb().run(sql`INSERT INTO ai_aside (task_id, at) VALUES (${taskId}, ${at}) ON CONFLICT(task_id) DO UPDATE SET at = excluded.at`);
  getDb().run(sql`INSERT INTO aside_log (task_id, at) VALUES (${taskId}, ${at})`);
  return { task, until: asideUntil(at) };
}

/** この間に戻した物は、押し間違いとみて「あとで」の回数から外す(#1625) */
export const ASIDE_SLIP_MS = 60_000;

/** 戻す(しまうのをやめる) */
export function clearAside(taskId: string, actor: Actor, now = Date.now()): { task: Task } | null {
  if (actor !== "human") throw new ValidationError("「あとで」から戻すのは人間だけです");
  const task = getTask(taskId);
  if (!task) return null;
  getDb().run(sql`DELETE FROM ai_aside WHERE task_id = ${taskId}`);
  getDb().run(sql`DELETE FROM aside_log WHERE task_id = ${taskId} AND at > ${new Date(now - ASIDE_SLIP_MS).toISOString()}`);
  return { task };
}

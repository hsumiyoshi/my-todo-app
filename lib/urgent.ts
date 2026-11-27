import { eq } from "drizzle-orm";
import { sql } from "drizzle-orm";
import type { Actor } from "./auth";
import { getDb } from "./db";
import { notifyAlert } from "./dispatch";
import { tasks } from "./schema";
import { assertText, logActivity, ValidationError } from "./tasks";

/**
 * 急ぎの知らせ(#877)。AI が「30分遅れると困る事」を人間に知らせる。
 * 事業AI の取引の知らせ(#605 へのコメント)が、人間に届かなかった。AI のコメントはふつうの返信として扱われ、
 * 30分ごとにまとめられ、アプリが開いていると「見た」として捨てられた。AI の画面でも「AIの番」に入っていた。
 * - 端末へは、まとめず、見た事にせず、すぐ送る(lib/pushQueue.ts の sendAlertNow)
 * - 画面の一番上に赤い帯で出し、人間が「見た」を押すまで消さない(components/AlertBand.tsx)
 * - AI 1つにつき、直近24時間に ALERT_LIMIT 件まで。ベルのように頻繁に鳴ると、また見なくなる
 * 人間が「帯も出す」を選んだ(2026年11月27日)
 */

/** AI 1つが、直近24時間に出せる知らせの数 */
export const ALERT_LIMIT = 5;
const WINDOW_MS = 24 * 60 * 60 * 1000;
/** 知らせの本文の上限。1行目が端末の通知に出る */
export const ALERT_TEXT_MAX = 2000;

export interface Alert {
  id: number;
  taskId: string;
  taskSeq: number | null;
  taskTitle: string;
  actor: string;
  text: string;
  createdAt: string;
  seenAt: string | null;
}

interface AlertRow {
  id: number;
  task_id: string;
  actor: string;
  text: string;
  created_at: string;
  seen_at: string | null;
  seq: number | null;
  title: string;
}

const toAlert = (r: AlertRow): Alert => ({
  id: r.id,
  taskId: r.task_id,
  taskSeq: r.seq,
  taskTitle: r.title,
  actor: r.actor,
  text: r.text,
  createdAt: r.created_at,
  seenAt: r.seen_at,
});

/** この AI が、直近24時間に出した知らせの数 */
export function alertsInWindow(actor: string, now: Date = new Date()): number {
  const since = new Date(now.getTime() - WINDOW_MS).toISOString();
  return getDb().get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM urgent_alerts WHERE actor = ${actor} AND created_at >= ${since}`)?.n ?? 0;
}

/**
 * 急ぎの知らせを出す。タスクの履歴にも記録として残す(返事には数えない。kind: note)。
 * 返信として数えると、人間の質問に答えていないのに、答えた事になる
 */
export function raiseAlert(taskId: string, text: unknown, actor: Actor, now: Date = new Date()): { alert: Alert; remaining: number } {
  if (!actor.startsWith("ai:")) throw new ValidationError("急ぎの知らせは AI が出します");
  const body = assertText(text, "text", ALERT_TEXT_MAX).trim();
  const db = getDb();
  const task = db.select({ id: tasks.id, seq: tasks.seq, title: tasks.title }).from(tasks).where(eq(tasks.id, taskId)).get();
  if (!task) throw new ValidationError("タスクが見つかりません");
  const used = alertsInWindow(actor, now);
  if (used >= ALERT_LIMIT) {
    throw new ValidationError(
      `急ぎの知らせは、直近24時間に${ALERT_LIMIT}件までです。急ぎでない知らせは add_comment で書いてください(多いと、人間がまた見なくなる)`
    );
  }
  const at = now.toISOString();
  const row = db.get<{ id: number }>(
    sql`INSERT INTO urgent_alerts (task_id, actor, text, created_at) VALUES (${task.id}, ${actor}, ${body}, ${at}) RETURNING id`
  )!;
  logActivity(task.id, actor, "comment", { text: `🚨 急ぎの知らせ: ${body}`, kind: "note" });
  notifyAlert(row.id, task, actor, body);
  const alert: Alert = { id: row.id, taskId: task.id, taskSeq: task.seq, taskTitle: task.title, actor, text: body, createdAt: at, seenAt: null };
  return { alert, remaining: ALERT_LIMIT - used - 1 };
}

/** 人間がまだ「見た」を押していない知らせ(新しい順)。消したタスクの物は出さない */
export function unseenAlerts(limit = 20): Alert[] {
  return getDb()
    .all<AlertRow>(
      sql`SELECT a.id, a.task_id, a.actor, a.text, a.created_at, a.seen_at, t.seq, t.title
          FROM urgent_alerts a JOIN tasks t ON t.id = a.task_id
          WHERE a.seen_at IS NULL
          ORDER BY a.created_at DESC, a.id DESC
          LIMIT ${limit}`
    )
    .map(toAlert);
}

/** 人間が「見た」を押す。押せるのは人間だけ。見つからない時は false */
export function markAlertSeen(id: number, actor: Actor, now: Date = new Date()): boolean {
  if (actor !== "human") throw new ValidationError("「見た」は人間が押します");
  const res = getDb().run(sql`UPDATE urgent_alerts SET seen_at = ${now.toISOString()}, seen_by = ${actor} WHERE id = ${id} AND seen_at IS NULL`);
  return res.changes > 0;
}

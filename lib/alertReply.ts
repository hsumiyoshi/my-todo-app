import { sql } from "drizzle-orm";
import { getDb } from "./db";

/**
 * 急ぎの知らせ(#877)への人間の返事を、知らせたAIへ届ける(32回目)。
 * 人間の担当のタスクに知らせを出すと、人間は帯からタスクを開いてコメントで返す。
 * 人間担当へのコメントは自分用メモとして、どのAIにも届けない決まりだった。急ぎの件の返事が黙って消えた。
 * 知らせの後の人間のコメントは、知らせたAI(と、作業用の子が出した時は受付の親)の返信待ちに出す。担当は変えない。
 * lib/urgent.ts は lib/tasks.ts を読むので、輪にならないよう、ここは DB だけを読む
 */

/** 知らせの後の人間の返事を、知らせたAIへ届ける間 */
export const ALERT_REPLY_MS = 48 * 60 * 60 * 1000;

/** タスクごとの、いちばん新しい急ぎの知らせ(出したAIと時刻) */
export function latestAlertByTask(): Map<string, { actor: string; at: string }> {
  // SQLite は MAX() と並べた列を、最大の行の値で返す
  const rows = getDb().all<{ task_id: string; actor: string; at: string }>(
    sql`SELECT task_id, actor, MAX(created_at) AS at FROM urgent_alerts GROUP BY task_id`
  );
  return new Map(rows.map((r) => [r.task_id, { actor: r.actor, at: r.at }]));
}

/** 知らせの後に書いた人間のコメントか(知らせから48時間の内) */
export function repliesToAlert(alert: { at: string } | undefined, commentAt: string): boolean {
  if (!alert || commentAt <= alert.at) return false;
  return Date.parse(commentAt) - Date.parse(alert.at) <= ALERT_REPLY_MS;
}

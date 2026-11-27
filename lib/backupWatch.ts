import { sql } from "drizzle-orm";
import { getDb } from "./db";

/**
 * 暗号化したバックアップが止まっていないかを見る(#906 の B3)。
 * Fly の外への控えは、GitHub Actions が週1回 /api/backup を読む形(#329)。鍵が無い・Actions が止まった時に、
 * 誰も気づけなかった。取った記録(守りの記録 security_events の kind=backup)が8日より古ければ、朝のリマインドに1行出す
 */
export const BACKUP_STALE_DAYS = 8;

/** 最後に暗号化したバックアップを渡した時刻(ISO)。記録が無ければ null */
export function lastBackupAt(): string | null {
  return getDb().get<{ at: string | null }>(sql`SELECT MAX(at) AS at FROM security_events WHERE kind = 'backup'`)?.at ?? null;
}

/**
 * 朝のリマインドの1行。最後のバックアップから8日以上たっていれば出す。
 * バックアップの公開鍵(BACKUP_AGE_RECIPIENT)の無い所は、バックアップを使っていないので出さない
 */
export function backupStaleLine(now = new Date(), env: Record<string, string | undefined> = process.env): string | null {
  if (!env.BACKUP_AGE_RECIPIENT) return null;
  const last = lastBackupAt();
  if (!last) return "💾 暗号化したバックアップを取った記録がありません。GitHub の backup の実行を確かめてください";
  const days = Math.floor((now.getTime() - Date.parse(last)) / 86_400_000);
  if (days < BACKUP_STALE_DAYS) return null;
  const day = new Date(last).toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric" });
  return `💾 バックアップが${days}日取れていません(最後は ${day})。GitHub の backup の実行を確かめてください`;
}

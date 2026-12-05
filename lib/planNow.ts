/**
 * 計画の現在地(#1122 の C)の、画面でも使う決まり。データベースを読まない(画面から読み込むため)
 */

/** これだけ動いていない計画は、色を変えて目立たせる */
export const IDLE_WARN_DAYS = 7;

/** 最後に動いた日から今日までの日数(日付で数える。今日は 0) */
export function idleDays(lastMovedAt: string, now: Date = new Date()): number {
  const day = (d: Date) => d.toLocaleDateString("sv-SE");
  const a = Date.parse(`${day(new Date(lastMovedAt))}T00:00:00Z`);
  const b = Date.parse(`${day(now)}T00:00:00Z`);
  return Math.max(0, Math.round((b - a) / 86_400_000));
}

/** 「今日」「昨日」「5日前」 */
export function idleLabel(days: number): string {
  return days === 0 ? "今日" : days === 1 ? "昨日" : `${days}日前`;
}

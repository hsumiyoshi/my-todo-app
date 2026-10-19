/**
 * 画面で使う日付の計算と表記を一か所にまとめる。
 * 表記の用語は「予定」(scheduled_date=やる日)と「締切」(due_date=外部の締切)に統一する
 */

export function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
}

export function todayLocal(): string {
  return ymd(new Date());
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00`);
  d.setDate(d.getDate() + days);
  return ymd(d);
}

/** 「今週」の終わり = 次の日曜(今日が日曜なら今日)。ホームの「今週」と週次の「今週中」で共有する */
export function weekEnd(today: string = todayLocal()): string {
  return addDays(today, (7 - new Date(`${today}T00:00:00`).getDay()) % 7);
}

/** カレンダーの週の頭 = その日を含む週の日曜(#285 で月曜始まりから改めた) */
export function weekStartOf(date: string): string {
  return addDays(date, -new Date(`${date}T00:00:00`).getDay());
}

/** 次の月曜 */
export function nextMonday(today: string = todayLocal()): string {
  const diff = (1 - new Date(`${today}T00:00:00`).getDay() + 7) % 7 || 7;
  return addDays(today, diff);
}

/** 行に出す短い表記: 10/03 */
export function fmtShort(date: string): string {
  return date.slice(5).replace("-", "/");
}

/** カードに出す長い表記: 2026/10/03 */
export function fmtLong(date: string): string {
  return date.replace(/-/g, "/");
}

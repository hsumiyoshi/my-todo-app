/**
 * 受付のチャット(#1156)で、受付に見せる日時。日本時間の「2026-12-06(日) 21:30」の形にする
 * (サーバーの時刻帯によらない。【アプリ】の今の日時と、タスクのコメントの時刻をそろえる)
 */
export function nowLabel(now: Date): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("ja-JP", {
      timeZone: "Asia/Tokyo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .map((x) => [x.type, x.value])
  );
  return `${p.year}-${p.month}-${p.day}(${p.weekday}) ${p.hour}:${p.minute}`;
}


/** 日本時間の日付(YYYY-MM-DD)。秘書の質問の「今日はここまで」(#1371)は、この日が替わると戻る */
export function tokyoDay(now: Date): string {
  return now.toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
}

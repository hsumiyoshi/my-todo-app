/**
 * 「あとで」(#998)の、画面でも使う決まり。データベースに触らない。
 * #1138 で、タスクの窓にも「あとで」を付けた(人間が選んだ)。AI の画面で「あとで」を出すのは
 * 質問・報告・名指し外れ・AI の番の物(lib/aiFeed.ts の ASIDE_FROM)。窓では、その目安をタスクの欄から見る
 */

interface AsideTaskFields {
  status: string;
  assigneeType: string;
  reportedAt?: string | null;
}

/**
 * 窓に「あとで」を出すか。終わったタスクは出さない。
 * AI の担当(AI の番・名指し外れ)・判断待ち(AI の質問)・報告のある物(報告を選ぶ番)に出す。
 * 人間だけのタスクには出さない(AI の画面に出ないので、しまっても見えない)
 */
export function canAside(t: AsideTaskFields): boolean {
  if (t.status === "done" || t.status === "archived") return false;
  return t.assigneeType === "ai" || t.status === "waiting" || !!t.reportedAt;
}

/** 「あとで」から戻る時刻(#998)。今日・明日はそう書き、それより先は日付で書く */
export function backAtLabel(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return "次の朝";
  const d = new Date(iso);
  const day = (x: Date) => x.toLocaleDateString("sv-SE");
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const hm = `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (day(d) === day(now)) return `今日 ${hm} `;
  if (day(d) === day(tomorrow)) return `明日 ${hm} `;
  return `${d.getMonth() + 1}/${d.getDate()} ${hm} `;
}

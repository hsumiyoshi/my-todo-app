/**
 * 毎日の物(#1783)の決まり。画面とサーバーの両方が使う(データベースは触らない)。
 * 毎日やる物に、朝、今日やる(#1477)の旗を自動で立てる。毎日の物は、次の2つ。
 * - 毎日・平日の繰り返しのタスク
 * - AI が毎日のように作って人間に渡すタスク。題名から日付を抜いた形が同じ物を、同じ物の続きと見る
 * 読み書きは lib/dailyMark.ts
 */

/** 前の何日のうちに同じ物があれば、毎日の物と見るか。1日抜けても続きと見る。3日にすると、週に2回の物が混ざる */
export const DAILY_BACK_DAYS = 2;

/** 題名の中の日付。「12/28」「2026-12-28」「12月28日(月)」 */
const DATE_IN_TITLE = /(?:\d{4}\s*[-/.年]\s*)?\d{1,2}\s*[-/月]\s*\d{1,2}(?!\d)日?(?:\s*\([日月火水木金土]\))?/g;

/** 題名から日付を抜いた形。日付が無い題名と、日付だけの題名は null(同じ物の続きかどうかを、題名で見分けられない) */
export function seriesName(title: string): string | null {
  const flat = title.normalize("NFKC");
  const name = flat.replace(DATE_IN_TITLE, " ").replace(/\(\s*\)/g, " ").replace(/\s+/g, " ").trim();
  return name && name !== flat.replace(/\s+/g, " ").trim() ? name : null;
}

/** その日のうちに作った物か見るための日。今日やるの日(朝4時で区切る)と違い、0時で区切る */
export const calendarDay = (d: Date): string => d.toLocaleDateString("sv-SE");

/** 日を足す・引く(YYYY-MM-DD) */
export function shiftDay(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * その日にやる、毎日の繰り返しか。毎日(day・1d)・平日(weekday)・週に5日以上の曜日指定(dow:12345 など)。
 * 平日と曜日指定は、その曜日の日だけ
 */
export function isDailyRecur(recur: string | null | undefined, day: string): boolean {
  if (recur === "day" || recur === "1d") return true;
  const dow = String(new Date(`${day}T00:00:00Z`).getUTCDay());
  const days = recur === "weekday" ? "12345" : (recur?.match(/^dow:([0-6]+)$/)?.[1] ?? "");
  return days.length >= 5 && days.includes(dow);
}

/** 作った日の並びが、毎日の物に当たるか(近い2日が、DAILY_BACK_DAYS より離れていない) */
export function isDailyRun(days: Iterable<string>): boolean {
  const all = [...days];
  return all.some((d) => all.some((e) => e < d && e >= shiftDay(d, -DAILY_BACK_DAYS)));
}

/** 毎日の物の1つ。kind は、繰り返しのタスク(recur)か、AI が毎日作る物(ai)か。on は、自動で旗を立てるか */
export interface DailySeries {
  name: string;
  kind: "recur" | "ai";
  on: boolean;
}

/** 旗を自動で立てた物か。人間が番号を付けるか、旗を付け直すと、人間が選んだ物になる */
export function isAutoMark(t: { todayBy?: string | null }): boolean {
  return t.todayBy === "auto";
}

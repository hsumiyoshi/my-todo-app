/**
 * 繰り返しの書き方と、次の日の決め方・画面に出す名前(#473)。画面と台帳の両方から使うので、データベースに触らない。
 *
 * 書き方(タスクの recur に入れる文字):
 * - day / weekday / week / month / monthend / lastbizday / <N>d / <N>w / <N>m(N は 1〜99。12m は毎年)
 * - dow:<曜日の数字>: 毎週、決めた曜日。0=日〜6=土。dow:135 = 毎週 月・水・金(#473)
 * - nth:<何番目><曜日の数字>: 毎月、第N◯曜日。何番目は 1〜4 か L(最終)。nth:22 = 第2火曜、nth:L5 = 最終金曜(#473)
 */

/** 曜日指定。数字は 0=日〜6=土 */
export const DOW_RECUR = /^dow:([0-6]{1,7})$/;
/** 第N◯曜日。1〜4 か L(最終)と、曜日の数字 */
export const NTH_RECUR = /^nth:([1-4L])([0-6])$/;
/** 台帳が受ける繰り返しの書き方すべて */
export const RECUR_PATTERN = /^(day|weekday|week|month|monthend|lastbizday|[1-9]\d?[dwm]|dow:[0-6]{1,7}|nth:[1-4L][0-6])$/;

export const WEEKDAY_NAMES = ["日", "月", "火", "水", "木", "金", "土"];

const iso = (d: Date) => d.toLocaleDateString("sv-SE");

/** 曜日指定で、その日より後で最初に来る日 */
export function nextDow(date: string, days: string): string {
  const d = new Date(`${date}T00:00:00`);
  for (let i = 0; i < 7; i++) {
    d.setDate(d.getDate() + 1);
    if (days.includes(String(d.getDay()))) break;
  }
  return iso(d);
}

/** その月の第N◯曜日。n は "1"〜"4" か "L"(最終)、m は1始まり */
export function nthWeekdayOf(y: number, m: number, n: string, dow: number): string {
  if (n === "L") {
    const d = new Date(y, m, 0);
    while (d.getDay() !== dow) d.setDate(d.getDate() - 1);
    return iso(d);
  }
  const d = new Date(y, m - 1, 1);
  while (d.getDay() !== dow) d.setDate(d.getDate() + 1);
  d.setDate(d.getDate() + 7 * (Number(n) - 1));
  return iso(d);
}

/** 第N◯曜日で、その日より後で最初に来る日。その月の分がまだ先ならその月、過ぎていれば翌月 */
export function nextNth(date: string, n: string, dow: number): string {
  const [y, m] = date.split("-").map(Number);
  const here = nthWeekdayOf(y, m, n, dow);
  if (here > date) return here;
  return m === 12 ? nthWeekdayOf(y + 1, 1, n, dow) : nthWeekdayOf(y, m + 1, n, dow);
}

/** 曜日指定・第N◯曜日なら、次の日。ほかの書き方なら null(台帳の今までの決め方に任せる) */
export function nextCalendarDay(date: string, recur: string): string | null {
  const dow = recur.match(DOW_RECUR);
  if (dow) return nextDow(date, dow[1]);
  const nth = recur.match(NTH_RECUR);
  if (nth) return nextNth(date, nth[1], Number(nth[2]));
  return null;
}

/** その日が、曜日指定・第N◯曜日の型に合う日か。ほかの書き方なら null */
export function onCalendarDay(date: string, recur: string): boolean | null {
  const day = new Date(`${date}T00:00:00`).getDay();
  const dow = recur.match(DOW_RECUR);
  if (dow) return dow[1].includes(String(day));
  const nth = recur.match(NTH_RECUR);
  if (nth) {
    const [y, m] = date.split("-").map(Number);
    return nthWeekdayOf(y, m, nth[1], Number(nth[2])) === date;
  }
  return null;
}

/** その日が月の第何週の曜日か。29日以降は「最終」とする(第5は無い月があるため) */
export function nthOfDate(date: string): string {
  const day = Number(date.slice(8, 10));
  return day > 28 ? "L" : String(Math.ceil(day / 7));
}

const FIXED_LABELS: Record<string, string> = {
  day: "毎日",
  weekday: "平日",
  week: "毎週",
  month: "毎月",
  monthend: "毎月末日",
  lastbizday: "毎月の最終営業日",
  "12m": "毎年",
};

/** 画面に出す名前。毎週 月・水・金 / 毎月 第2火曜 / 3日ごと など */
export function recurLabel(recur: string): string {
  if (FIXED_LABELS[recur]) return FIXED_LABELS[recur];
  const dow = recur.match(DOW_RECUR);
  if (dow) return `毎週 ${[...new Set(dow[1])].sort().map((c) => WEEKDAY_NAMES[Number(c)]).join("・")}`;
  const nth = recur.match(NTH_RECUR);
  if (nth) return `毎月 ${nth[1] === "L" ? "最終" : `第${nth[1]}`}${WEEKDAY_NAMES[Number(nth[2])]}曜`;
  const step = recur.match(/^(\d+)([dwm])$/);
  if (step) return `${step[1]}${step[2] === "d" ? "日" : step[2] === "w" ? "週" : "か月"}ごと`;
  return recur;
}

/**
 * 日本の祝日(国民の祝日に関する法律)を、年ごとに計算で出す。外の暦のサービスに頼らない。
 * 2020年以降の決まりで計算する(東京五輪の年の特例は入れない)。春分・秋分は 2099年まで使える近似式。
 * 振替休日(祝日が日曜なら次の平日)と、国民の休日(祝日に挟まれた平日)も含める
 */

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

/** その月の n 回目の月曜 */
function nthMonday(y: number, m: number, n: number): number {
  const first = new Date(y, m - 1, 1).getDay();
  const offset = (8 - first) % 7; // 最初の月曜までの日数
  return 1 + offset + (n - 1) * 7;
}

function vernalEquinox(y: number): number {
  return Math.floor(20.8431 + 0.242194 * (y - 1980) - Math.floor((y - 1980) / 4));
}

function autumnalEquinox(y: number): number {
  return Math.floor(23.2488 + 0.242194 * (y - 1980) - Math.floor((y - 1980) / 4));
}

const cache = new Map<number, Map<string, string>>();

/** その年の祝日(日付 → 名前) */
export function holidaysOf(y: number): Map<string, string> {
  const hit = cache.get(y);
  if (hit) return hit;
  const base: [string, string][] = [
    [ymd(y, 1, 1), "元日"],
    [ymd(y, 1, nthMonday(y, 1, 2)), "成人の日"],
    [ymd(y, 2, 11), "建国記念の日"],
    [ymd(y, 2, 23), "天皇誕生日"],
    [ymd(y, 3, vernalEquinox(y)), "春分の日"],
    [ymd(y, 4, 29), "昭和の日"],
    [ymd(y, 5, 3), "憲法記念日"],
    [ymd(y, 5, 4), "みどりの日"],
    [ymd(y, 5, 5), "こどもの日"],
    [ymd(y, 7, nthMonday(y, 7, 3)), "海の日"],
    [ymd(y, 8, 11), "山の日"],
    [ymd(y, 9, nthMonday(y, 9, 3)), "敬老の日"],
    [ymd(y, 9, autumnalEquinox(y)), "秋分の日"],
    [ymd(y, 10, nthMonday(y, 10, 2)), "スポーツの日"],
    [ymd(y, 11, 3), "文化の日"],
    [ymd(y, 11, 23), "勤労感謝の日"],
  ];
  const map = new Map(base);
  const dateOf = (s: string) => new Date(`${s}T00:00:00`);
  const fmt = (d: Date) => ymd(d.getFullYear(), d.getMonth() + 1, d.getDate());

  // 国民の休日: 前後の日が祝日で挟まれた平日(敬老の日と秋分の日の間など)
  for (const [s] of base) {
    const next2 = dateOf(s);
    next2.setDate(next2.getDate() + 2);
    const mid = dateOf(s);
    mid.setDate(mid.getDate() + 1);
    if (map.has(fmt(next2)) && !map.has(fmt(mid)) && mid.getDay() !== 0) map.set(fmt(mid), "国民の休日");
  }
  // 振替休日: 祝日が日曜なら、その後の最初の祝日でない日
  for (const [s] of [...map]) {
    const d = dateOf(s);
    if (d.getDay() !== 0) continue;
    do d.setDate(d.getDate() + 1);
    while (map.has(fmt(d)));
    if (d.getFullYear() === y) map.set(fmt(d), "振替休日");
  }
  const sorted = new Map([...map].sort(([a], [b]) => a.localeCompare(b)));
  cache.set(y, sorted);
  return sorted;
}

/** その日の祝日名。祝日でなければ null */
export function holidayName(date: string): string | null {
  const y = Number(date.slice(0, 4));
  if (!Number.isFinite(y) || y < 2020 || y > 2099) return null;
  return holidaysOf(y).get(date) ?? null;
}

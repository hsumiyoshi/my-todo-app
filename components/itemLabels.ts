import { daysBetween, type ItemView } from "@/lib/items/model";

/**
 * もの・こと・人(#893)の画面で、日付と間を短い言葉にする。画面の外でも試せるように、部品から分けて置く
 */

const DOW = ["日", "月", "火", "水", "木", "金", "土"];

/** 12/01(火) */
export function dayWithDow(day: string): string {
  const dow = DOW[new Date(`${day}T00:00:00Z`).getUTCDay()];
  return `${day.slice(5).replace("-", "/")}(${dow})`;
}

/** 次の日付までの言葉: 今日・明日・あと4日・3日過ぎ */
export function untilLabel(day: string, today: string): string {
  const n = daysBetween(today, day);
  if (n === 0) return "今日";
  if (n === 1) return "明日";
  return n > 0 ? `あと${n}日` : `${-n}日過ぎ`;
}

/** 最後に関わった日の言葉: 今日・昨日・12日前・まだ無い */
export function sinceLabel(day: string | null, today: string): string {
  if (!day) return "まだ無い";
  const n = daysBetween(day, today);
  if (n === 0) return "今日";
  if (n === 1) return "昨日";
  return `${n}日前`;
}

/** 「日付が近い物」の並び: 早い日から */
export const soonItems = (items: ItemView[]) => items.filter((i) => i.soon && i.next).sort((a, b) => a.next!.date.localeCompare(b.next!.date));

/** 「間が空いている物」の並び: 長く空いている物から */
export const gapItems = (items: ItemView[]) => items.filter((i) => i.overdueDays !== null).sort((a, b) => b.overdueDays! - a.overdueDays!);

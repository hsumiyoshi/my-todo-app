import { addDays, fmtShort, todayLocal } from "./dates";
import type { Bookmark } from "@/lib/bookmarks/model";

/**
 * ブックマークの入口のページ(#891)で、カードを棚ごとに分け、日を短く出す。画面の外でも試せるように、部品から分けて置く
 */

/** 最後に直した日が、今日を含めてこの日数の内なら「新しい」の印を付ける */
export const FRESH_DAYS = 3;

/** 「今日」「昨日」「3日前」、それより前は「11/20」 */
export function dayLabel(day: string, today: string = todayLocal()): string {
  if (day === today) return "今日";
  for (let n = 1; n < 7; n++) if (day === addDays(today, -n)) return n === 1 ? "昨日" : `${n}日前`;
  return fmtShort(day);
}

/** この数日のうちに、ページを直したか(先の日付は数えない) */
export const isFresh = (b: Pick<Bookmark, "pageUpdatedOn">, today: string) =>
  !!b.pageUpdatedOn && b.pageUpdatedOn <= today && b.pageUpdatedOn > addDays(today, -FRESH_DAYS);

/** 棚ごとに分ける。棚は、その棚の物を初めて足した順(新しい棚は後ろ)。棚の無い物は最後。棚の中は、渡された順のまま */
export function groupByShelf<T extends Pick<Bookmark, "shelf" | "createdAt">>(items: T[]): { shelf: string | null; items: T[] }[] {
  const first = new Map<string | null, string>();
  for (const b of items) {
    const k = b.shelf ?? null;
    const at = first.get(k);
    if (at === undefined || b.createdAt < at) first.set(k, b.createdAt);
  }
  const keys = [...first.keys()].sort((a, b) => (a === null ? 1 : b === null ? -1 : first.get(a)!.localeCompare(first.get(b)!)));
  return keys.map((shelf) => ({ shelf, items: items.filter((b) => (b.shelf ?? null) === shelf) }));
}

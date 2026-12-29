/**
 * 「タスク一覧」の並べ方(#644)。状態ごとの画面を1つにまとめ、並びを「やる順」「日付順」「動いた順」から選べるようにした。
 * - やる順: 依存図の「あなたの番」と同じ4つの段(lib/turnRank.ts)に分け、段の見出しを付ける
 * - 日付順: やる日(予定日と締切の早い方)の早い順。日付の無い物は、後ろにまとめる
 * - 動いた順(#1831): 人間か AI が最後に中身を変えた時刻(lib/moved.ts)の新しい順。下へ行くほど、長く止まっている
 * やる順と日付順では、日付も優先度も無い物は、新しく作った順に並べる(足したばかりのタスクが、いちばん下へ行かないように)。
 * 画面(components/)とテストの両方から使うので、ほかの物に頼らない
 */
import { doDate, rankTurns, TIER_LABELS, type Rankable } from "./turnRank";

export type ListOrder = "turn" | "date" | "moved";
export const LIST_ORDERS: ListOrder[] = ["turn", "date", "moved"];
export const LIST_ORDER_LABELS: Record<ListOrder, string> = { turn: "やる順", date: "日付順", moved: "動いた順" };
export const DEFAULT_LIST_ORDER: ListOrder = "turn";

export const isListOrder = (v: unknown): v is ListOrder => (LIST_ORDERS as unknown[]).includes(v);

/** 並べる物。createdAt は、手がかり(日付・優先度・待たせている件数)の無い物どうしの順に使う */
export interface Listable extends Rankable {
  createdAt: string;
  movedAt?: string | null;
}

/** 一覧の1区切り。label は見出し(null なら見出しを出さない) */
export interface ListSection<T> {
  key: string;
  label: string | null;
  rows: T[];
}

/** 順の手がかりが無い(日付・優先度が無く、待たせてもいない) */
const plain = (n: Rankable) => n.priority === null && doDate(n) === null && n.waiting === 0;
const newestFirst = <T extends Listable>(rows: T[]) => [...rows].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
const sq = (n: Rankable) => n.seq ?? Number.MAX_SAFE_INTEGER;

/**
 * 区切りに分けて並べる。空の区切りは返さない。
 * - やる順: 段ごと。「その他」の段のうち、手がかりの無い物は、後ろに新しく作った順で置く
 * - 日付順: 「日付あり」(やる日の早い順 → 番号)と「日付なし」(新しく作った順)
 * - 動いた順: 今日・きのう・2日前から7日前・それより前
 */
export function sectionsFor<T extends Listable>(rows: T[], order: ListOrder, today: string): ListSection<T>[] {
  if (order === "date") {
    const dated = rows.filter((r) => doDate(r) !== null).sort((a, b) => doDate(a)!.localeCompare(doDate(b)!) || sq(a) - sq(b));
    const undated = newestFirst(rows.filter((r) => doDate(r) === null));
    return [
      { key: "dated", label: "日付あり", rows: dated },
      { key: "undated", label: "日付なし", rows: undated },
    ].filter((s) => s.rows.length > 0);
  }
  if (order === "moved") {
    const at = (r: T) => r.movedAt ?? r.createdAt;
    // きょうから何日前に動いたか(時刻の付いた日付の字を、その端末の日付にそろえてから比べる)
    const days = (r: T) => Math.round((Date.parse(`${today}T00:00:00`) - new Date(at(r)).setHours(0, 0, 0, 0)) / 86_400_000);
    const sorted = [...rows].sort((a, b) => at(b).localeCompare(at(a)) || sq(b) - sq(a));
    return [
      { key: "moved-0", label: "今日動いた", rows: sorted.filter((r) => days(r) <= 0) },
      { key: "moved-1", label: "きのう動いた", rows: sorted.filter((r) => days(r) === 1) },
      { key: "moved-7", label: "7日のうちに動いた", rows: sorted.filter((r) => days(r) > 1 && days(r) <= 7) },
      { key: "moved-old", label: "7日より長く動いていない", rows: sorted.filter((r) => days(r) > 7) },
    ].filter((s) => s.rows.length > 0);
  }
  const out: ListSection<T>[] = [];
  for (const { node, tier } of rankTurns(rows, today)) {
    const last = out[out.length - 1];
    if (last?.key === tier) last.rows.push(node);
    else out.push({ key: tier, label: TIER_LABELS[tier], rows: [node] });
  }
  for (const section of out) {
    if (section.key !== "later") continue;
    section.rows = [...section.rows.filter((r) => !plain(r)), ...newestFirst(section.rows.filter(plain))];
  }
  return out;
}

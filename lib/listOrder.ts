/**
 * 「タスク一覧」の並べ方(#644)。状態ごとの画面を1つにまとめ、並びを「やる順」と「日付順」から選べるようにした。
 * - やる順: 依存図の「あなたの番」と同じ4つの段(lib/turnRank.ts)に分け、段の見出しを付ける
 * - 日付順: やる日(予定日と締切の早い方)の早い順。日付の無い物は、後ろにまとめる
 * どちらでも、日付も優先度も無い物は、新しく作った順に並べる(足したばかりのタスクが、いちばん下へ行かないように)。
 * 画面(components/)とテストの両方から使うので、ほかの物に頼らない
 */
import { doDate, rankTurns, TIER_LABELS, type Rankable } from "./turnRank";

export type ListOrder = "turn" | "date";
export const LIST_ORDERS: ListOrder[] = ["turn", "date"];
export const LIST_ORDER_LABELS: Record<ListOrder, string> = { turn: "やる順", date: "日付順" };
export const DEFAULT_LIST_ORDER: ListOrder = "turn";

export const isListOrder = (v: unknown): v is ListOrder => (LIST_ORDERS as unknown[]).includes(v);

/** 並べる物。createdAt は、手がかり(日付・優先度・待たせている件数)の無い物どうしの順に使う */
export interface Listable extends Rankable {
  createdAt: string;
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

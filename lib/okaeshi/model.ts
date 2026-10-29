/**
 * お返し帳(#382)の言葉と形。画面でも使うので、台帳を読まないこのファイルに置く(読み書きは store.ts)
 */

export const BOOKS = ["private", "business"] as const;
export type Book = (typeof BOOKS)[number];
export const BOOK_LABELS: Record<Book, string> = { private: "私用", business: "事業" };

/** received: もらった・してもらった。given: こちらからした(お返しでない贈り物も含む) */
export const DIRECTIONS = ["received", "given"] as const;
export type Direction = (typeof DIRECTIONS)[number];

export const KINDS = ["item", "help", "celebration", "other"] as const;
export type Kind = (typeof KINDS)[number];
export const KIND_LABELS: Record<Kind, string> = { item: "物", help: "手伝い", celebration: "お祝い", other: "ほか" };

/** お返し: needed 要る・done 済み・none 要らない。こちらからした物には無い */
export const RETURN_STATES = ["needed", "done", "none"] as const;
export type ReturnState = (typeof RETURN_STATES)[number];
export const RETURN_LABELS: Record<ReturnState, string> = { needed: "要る", done: "済み", none: "要らない" };

export interface OkaeshiRecord {
  id: number;
  book: Book;
  direction: Direction;
  date: string;
  person: string;
  what: string;
  kind: Kind;
  occasion: string | null;
  returnState: ReturnState | null;
  returnWhat: string | null;
  returnedOn: string | null;
  memo: string | null;
  /** 金額の目安(円)。お返しの目安に使う */
  amount: number | null;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
}

export interface OkaeshiPerson {
  name: string;
  /** もらった・してもらった数、こちらからした数、お返しが要る数 */
  received: number;
  given: number;
  needed: number;
  /** 一番新しい記録の日付 */
  last: string;
}

/** 金額の目安の上限(円) */
export const AMOUNT_MAX = 10_000_000;

/** 金額の目安を円の数に読む。「3,000」「３０００」「3000円」「¥3000」は読める。空なら null、読めなければ undefined */
export function parseAmount(v: unknown): number | null | undefined {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v === "number") return Number.isInteger(v) && v >= 0 && v <= AMOUNT_MAX ? v : undefined;
  if (typeof v !== "string") return undefined;
  const t = v.replace(/[０-９]/gu, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/[,，\s円¥￥]/gu, "");
  if (t === "") return null;
  if (!/^\d+$/.test(t)) return undefined;
  const n = Number(t);
  return n <= AMOUNT_MAX ? n : undefined;
}


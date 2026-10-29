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

/** 金額らしい書き方(1,000円・3千円・2万円・¥500)。お返し帳には金額を残さない */
const AMOUNT_RE = /[0-9０-９][0-9０-９,，.．]*\s*[万千]?\s*円|[¥￥]\s*[0-9０-９]/u;
export function containsAmount(text: string): boolean {
  return AMOUNT_RE.test(text);
}


import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { AMOUNT_MAX, BOOKS, DIRECTIONS, KINDS, RETURN_STATES, type Book, type Direction, type Kind, type OkaeshiPerson, type OkaeshiRecord, parseAmount, type ReturnState } from "./model";

export * from "./model";

/**
 * お返し帳(#382): 人にもらった物・してもらったことと、こちらから返した物を残し、お返しを忘れないようにする。
 * 私用と事業の2冊(札)に分ける。金額の目安(円)も残せる(人間が「my-todo のデータベースに残ってもよい」と決めた)
 */

export class OkaeshiInputError extends Error {}

/** 文の長さの上限 */
const MAX = { person: 60, what: 200, occasion: 200, returnWhat: 200, memo: 1000 } as const;
type TextField = keyof typeof MAX;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface OkaeshiInput {
  direction?: Direction;
  date?: string;
  person?: string;
  what?: string;
  kind?: Kind;
  occasion?: string | null;
  returnState?: ReturnState | null;
  returnWhat?: string | null;
  returnedOn?: string | null;
  memo?: string | null;
  amount?: number | null;
}

const pick = <T extends string>(list: readonly T[], v: unknown, name: string): T => {
  if (typeof v !== "string" || !(list as readonly string[]).includes(v)) throw new OkaeshiInputError(`${name}が読めません(${list.join(" / ")})`);
  return v as T;
};

function text(field: TextField, v: unknown, required: boolean): string | null {
  if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) {
    if (required) throw new OkaeshiInputError(field === "person" ? "誰から(誰へ)かを書いてください" : "何をもらったか(したか)を書いてください");
    return null;
  }
  if (typeof v !== "string") throw new OkaeshiInputError(`${FIELD_NAMES[field]}は文字で送ってください`);
  const t = v.trim();
  if (t.length > MAX[field]) throw new OkaeshiInputError(`${FIELD_NAMES[field]}は${MAX[field]}字までです`);
  return t;
}
const FIELD_NAMES: Record<TextField, string> = { person: "誰", what: "何を", occasion: "きっかけ", returnWhat: "返した物", memo: "メモ" };

function date(v: unknown, name: string): string | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || !DATE_RE.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) throw new OkaeshiInputError(`${name}は YYYY-MM-DD で書いてください`);
  return v;
}

/** 渡された欄だけを確かめる(足す時は誰・何をが要る) */
export function cleanInput(raw: unknown, adding: boolean): OkaeshiInput {
  if (!raw || typeof raw !== "object") throw new OkaeshiInputError("中身が読めません");
  const r = raw as Record<string, unknown>;
  const out: OkaeshiInput = {};
  if (r.direction !== undefined) out.direction = pick(DIRECTIONS, r.direction, "もらった・した");
  if (r.kind !== undefined) out.kind = pick(KINDS, r.kind, "種類");
  if (r.returnState !== undefined) out.returnState = r.returnState === null || r.returnState === "" ? null : pick(RETURN_STATES, r.returnState, "お返し");
  if (r.date !== undefined) out.date = date(r.date, "日付") ?? undefined;
  if (r.returnedOn !== undefined) out.returnedOn = date(r.returnedOn, "返した日");
  for (const f of ["person", "what"] as const) if (adding || r[f] !== undefined) out[f] = text(f, r[f], true)!;
  for (const f of ["occasion", "returnWhat", "memo"] as const) if (r[f] !== undefined) out[f] = text(f, r[f], false);
  if (r.amount !== undefined) {
    const n = parseAmount(r.amount);
    if (n === undefined) throw new OkaeshiInputError(`金額の目安は円の数字で書いてください(例: 3000。${AMOUNT_MAX.toLocaleString("ja-JP")}円まで)`);
    out.amount = n;
  }
  return out;
}

type Row = {
  id: number;
  book: string;
  direction: string;
  date: string;
  person: string;
  what: string;
  kind: string;
  occasion: string | null;
  return_state: string | null;
  return_what: string | null;
  returned_on: string | null;
  memo: string | null;
  amount: number | null;
  created_at: string;
  created_by: string;
  updated_at: string;
};
const toRecord = (r: Row): OkaeshiRecord => ({
  id: r.id,
  book: r.book as Book,
  direction: r.direction as Direction,
  date: r.date,
  person: r.person,
  what: r.what,
  kind: r.kind as Kind,
  occasion: r.occasion,
  returnState: r.return_state as ReturnState | null,
  returnWhat: r.return_what,
  returnedOn: r.returned_on,
  memo: r.memo,
  amount: r.amount,
  createdAt: r.created_at,
  createdBy: r.created_by,
  updatedAt: r.updated_at,
});

export function getRecord(id: number, book?: Book): OkaeshiRecord | null {
  const r = getDb().get<Row>(sql`SELECT * FROM okaeshi_records WHERE id = ${id}`);
  // 札が違う物は無い物として扱う(ほかの冊の記録があることも見せない)
  return r && (!book || r.book === book) ? toRecord(r) : null;
}

/**
 * 1件足す。日付が無ければ today。もらった物のお返しは、書いていなければ「要る」にする(忘れないための帳面なので)。
 * 返した物か返した日を書いてあれば「済み」にする。
 * こちらからした物にはお返しの欄を持たせない
 */
export function addRecord(book: Book, raw: unknown, actor: string, today: string, now = new Date()): OkaeshiRecord {
  const input = cleanInput(raw, true);
  const direction = input.direction ?? "received";
  const received = direction === "received";
  const at = now.toISOString();
  const db = getDb();
  db.run(sql`INSERT INTO okaeshi_records (book, direction, date, person, what, kind, occasion, return_state, return_what, returned_on, memo, amount, created_at, created_by, updated_at)
    VALUES (${pick(BOOKS, book, "札")}, ${direction}, ${input.date ?? today}, ${input.person!}, ${input.what!}, ${input.kind ?? "item"}, ${input.occasion ?? null},
      ${received ? (input.returnState ?? (input.returnWhat || input.returnedOn ? "done" : "needed")) : null}, ${received ? (input.returnWhat ?? null) : null}, ${received ? (input.returnedOn ?? null) : null},
      ${input.memo ?? null}, ${input.amount ?? null}, ${at}, ${actor}, ${at})`);
  const id = db.get<{ id: number }>(sql`SELECT last_insert_rowid() AS id`)!.id;
  return getRecord(id)!;
}

/**
 * 直す。book を渡すと、その札の記録だけを直せる(AIは自分の冊だけ)。
 * 返した物か返した日を書いたら、お返しを「済み」にする(書き忘れで「要る」に残さない)
 */
export function updateRecord(id: number, raw: unknown, opts: { book?: Book; moveTo?: Book } = {}, now = new Date()): OkaeshiRecord {
  const cur = getRecord(id, opts.book);
  if (!cur) throw new OkaeshiInputError(`記録 ${id} が見つかりません`);
  const input = cleanInput(raw, false);
  const next = { ...cur, ...input, book: opts.moveTo ? pick(BOOKS, opts.moveTo, "札") : cur.book };
  if (next.direction === "given") {
    next.returnState = null;
    next.returnWhat = null;
    next.returnedOn = null;
  } else {
    if ((input.returnWhat || input.returnedOn) && input.returnState === undefined) next.returnState = "done";
    if (next.returnState === null) next.returnState = "needed";
  }
  getDb().run(sql`UPDATE okaeshi_records SET book = ${next.book}, direction = ${next.direction}, date = ${next.date}, person = ${next.person}, what = ${next.what},
    kind = ${next.kind}, occasion = ${next.occasion}, return_state = ${next.returnState}, return_what = ${next.returnWhat}, returned_on = ${next.returnedOn},
    memo = ${next.memo}, amount = ${next.amount}, updated_at = ${now.toISOString()} WHERE id = ${id}`);
  return getRecord(id)!;
}

export function deleteRecord(id: number): boolean {
  return getDb().run(sql`DELETE FROM okaeshi_records WHERE id = ${id}`).changes > 0;
}

export interface OkaeshiFilter {
  book?: Book;
  person?: string;
  /** お返しが「要る」物だけ */
  needsReturn?: boolean;
  limit?: number;
}

/** 新しい順(日付 → 足した順)。上限は500件 */
export function listRecords(f: OkaeshiFilter = {}): OkaeshiRecord[] {
  const limit = Math.min(Math.max(1, f.limit ?? 200), 500);
  const rows = getDb().all<Row>(sql`SELECT * FROM okaeshi_records
    WHERE (${f.book ?? null} IS NULL OR book = ${f.book ?? null})
      AND (${f.person ?? null} IS NULL OR person = ${f.person ?? null})
      AND (${f.needsReturn ? 1 : 0} = 0 OR (direction = 'received' AND return_state = 'needed'))
    ORDER BY date DESC, id DESC LIMIT ${limit}`);
  return rows.map(toRecord);
}

/** 記録のある人。新しい記録のある人から(足す欄の候補と、人ごとの絞り込みに使う) */
export function listPeople(book?: Book): OkaeshiPerson[] {
  return getDb().all<OkaeshiPerson>(sql`SELECT person AS name,
      SUM(direction = 'received') AS received,
      SUM(direction = 'given') AS given,
      SUM(direction = 'received' AND return_state = 'needed') AS needed,
      MAX(date) AS last
    FROM okaeshi_records WHERE (${book ?? null} IS NULL OR book = ${book ?? null})
    GROUP BY person ORDER BY last DESC, name`);
}

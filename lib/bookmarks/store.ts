import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { type Bookmark, BookmarkInputError, cleanBookmarkInput, hostOf } from "./model";

export * from "./model";

/**
 * ブックマーク(#518): 資料のリンク(事業AIが作った図鑑など)を、タスクの報告の中に埋もれさせず、いつでも開ける所に置く。
 * 人間は画面で全部を見て、足す・直す・消すができる。AIは MCP の bookmark_* で、自分が足した物だけを読み・直す(消すのは人間だけ)
 */

type Row = {
  id: number;
  title: string;
  url: string;
  note: string | null;
  created_at: string;
  created_by: string;
  updated_at: string;
  updated_by: string;
};
const toBookmark = (r: Row): Bookmark => ({
  id: r.id,
  title: r.title,
  url: r.url,
  note: r.note,
  createdAt: r.created_at,
  createdBy: r.created_by,
  updatedAt: r.updated_at,
  updatedBy: r.updated_by,
});

/** createdBy を渡すと、その人が足した物だけを返す(AIは自分の物だけ) */
export function getBookmark(id: number, createdBy?: string): Bookmark | null {
  const r = getDb().get<Row>(sql`SELECT * FROM bookmarks WHERE id = ${id}`);
  return r && (!createdBy || r.created_by === createdBy) ? toBookmark(r) : null;
}

export function findBookmarkByUrl(url: string): Bookmark | null {
  const r = getDb().get<Row>(sql`SELECT * FROM bookmarks WHERE url = ${url}`);
  return r ? toBookmark(r) : null;
}

/** 新しく足した順。上限は500件 */
export function listBookmarks(f: { createdBy?: string; limit?: number } = {}): Bookmark[] {
  const limit = Math.min(Math.max(1, f.limit ?? 500), 500);
  return getDb()
    .all<Row>(sql`SELECT * FROM bookmarks WHERE (${f.createdBy ?? null} IS NULL OR created_by = ${f.createdBy ?? null}) ORDER BY created_at DESC, id DESC LIMIT ${limit}`)
    .map(toBookmark);
}

/**
 * 1件足す。同じ URL が既にあれば足さず、その1件を existing として返す(同じリンクを2行にしない)。
 * 呼ぶ側が、既にある物をどこまで見せるかを決める(AIには、ほかの人が足した物の中身を見せない)
 */
export function addBookmark(raw: unknown, actor: string, now = new Date()): { bookmark: Bookmark; existing: boolean } {
  const input = cleanBookmarkInput(raw, true);
  const url = input.url!;
  const found = findBookmarkByUrl(url);
  if (found) return { bookmark: found, existing: true };
  const at = now.toISOString();
  const db = getDb();
  db.run(sql`INSERT INTO bookmarks (title, url, note, created_at, created_by, updated_at, updated_by)
    VALUES (${input.title!}, ${url}, ${input.note ?? null}, ${at}, ${actor}, ${at}, ${actor})`);
  const id = db.get<{ id: number }>(sql`SELECT last_insert_rowid() AS id`)!.id;
  return { bookmark: getBookmark(id)!, existing: false };
}

/**
 * 直す(送った欄だけ)。createdBy を渡すと、その人が足した物だけを直せる。
 * URL をほかの行と同じにする直し方は断る。題名を空にすると URL の場所に戻す
 */
export function updateBookmark(id: number, raw: unknown, actor: string, opts: { createdBy?: string } = {}, now = new Date()): Bookmark {
  const cur = getBookmark(id, opts.createdBy);
  if (!cur) throw new BookmarkInputError(`ブックマーク ${id} が見つかりません`);
  const input = cleanBookmarkInput(raw, false);
  const url = input.url ?? cur.url;
  if (url !== cur.url) {
    const other = findBookmarkByUrl(url);
    if (other && other.id !== id) throw new BookmarkInputError(`この URL は既にブックマークにあります(${other.id}番)`);
  }
  const title = input.title === undefined ? cur.title : input.title || hostOf(url);
  const note = input.note === undefined ? cur.note : input.note;
  getDb().run(sql`UPDATE bookmarks SET title = ${title}, url = ${url}, note = ${note}, updated_at = ${now.toISOString()}, updated_by = ${actor} WHERE id = ${id}`);
  return getBookmark(id)!;
}

export function deleteBookmark(id: number): boolean {
  return getDb().run(sql`DELETE FROM bookmarks WHERE id = ${id}`).changes > 0;
}

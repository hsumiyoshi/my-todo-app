import { sql } from "drizzle-orm";
import { aiFamilyRoot } from "../aliases";
import { getDb } from "../db";
import { reportedByMine } from "../transitions";
import { type Bookmark, type BookmarkInput, type BookmarkPhase, BookmarkInputError, cleanBookmarkInput, hostOf } from "./model";

export * from "./model";

/**
 * ブックマーク(#518): 資料のリンク(事業AIが作った図鑑など)を、タスクの報告の中に埋もれさせず、いつでも開ける所に置く。
 * 人間は画面で全部を見て、足す・直す・消すができる。AIは MCP の bookmark_* で、自分の家族(受付の親と作業用の子たち)が足した物だけを読み・直す(消すのは人間だけ)。
 * #891: AI が作ったページの入口にする。1件ごとに、いつ開くか・いまの状態・最後に直した日・棚・関係するタスクを持つ
 */

type Row = {
  id: number;
  title: string;
  url: string;
  note: string | null;
  open_when: string | null;
  state: string | null;
  state_at: string | null;
  phase: string | null;
  page_updated_on: string | null;
  shelf: string | null;
  entrance: number | null;
  task_id: string | null;
  created_at: string;
  created_by: string;
  updated_at: string;
  updated_by: string;
};
type TaskRow = Row & { t_id: string | null; t_seq: number | null; t_title: string | null };

const toBookmark = (r: Row): Bookmark => ({
  id: r.id,
  title: r.title,
  url: r.url,
  note: r.note,
  openWhen: r.open_when,
  state: r.state,
  stateAt: r.state_at,
  phase: (r.phase as BookmarkPhase | null) ?? "live",
  pageUpdatedOn: r.page_updated_on,
  shelf: r.shelf,
  entrance: !!r.entrance,
  taskId: r.task_id,
  createdAt: r.created_at,
  createdBy: r.created_by,
  updatedAt: r.updated_at,
  updatedBy: r.updated_by,
});

/**
 * owner が持つ物か。AI は、自分の家族(受付の親と、その作業用の子たち。#814 の C)が足した物を持つ。
 * 子が足したページの状態も、受付の親が区切りごとに書き直せるようにする(#891)。
 * 子からも、親と兄弟が足した物を読み・直せる(#1018)。作業は毎回別の子がするので、前の子や親が足したページの状態を、
 * 今の子が書き直せなかった(子は名前を親に替えて直していた)
 */
export const ownsBookmark = (createdBy: string, owner?: string) => !owner || reportedByMine(createdBy, aiFamilyRoot(owner));
const owns = ownsBookmark;

/** owner を渡すと、その人(AI なら子の分も)が足した物だけを返す */
export function getBookmark(id: number, owner?: string): Bookmark | null {
  const r = getDb().get<Row>(sql`SELECT * FROM bookmarks WHERE id = ${id}`);
  return r && owns(r.created_by, owner) ? toBookmark(r) : null;
}

export function findBookmarkByUrl(url: string): Bookmark | null {
  const r = getDb().get<Row>(sql`SELECT * FROM bookmarks WHERE url = ${url}`);
  return r ? toBookmark(r) : null;
}

/**
 * 新しく足した順。上限は500件。withTask で、関係するタスクの番号と題名を付ける(人間の画面。消したタスクは null)
 */
export function listBookmarks(f: { owner?: string; limit?: number; withTask?: boolean } = {}): Bookmark[] {
  const limit = Math.min(Math.max(1, f.limit ?? 500), 500);
  const rows = getDb().all<TaskRow>(sql`SELECT b.*, t.id AS t_id, t.seq AS t_seq, t.title AS t_title
    FROM bookmarks b LEFT JOIN tasks t ON t.id = b.task_id
    ORDER BY b.created_at DESC, b.id DESC`);
  return rows
    .filter((r) => owns(r.created_by, f.owner))
    .slice(0, limit)
    .map((r) => {
      const b = toBookmark(r);
      if (f.withTask && b.taskId) b.task = r.t_id ? { id: r.t_id, seq: r.t_seq, title: r.t_title ?? "" } : null;
      return b;
    });
}

/** 関係するタスクの番号・id を、台帳のタスクの id に読み替える(無ければ断る) */
function taskIdOf(ref: BookmarkInput["task"]): string | null {
  if (!ref) return null;
  const db = getDb();
  const found =
    "seq" in ref ? db.get<{ id: string }>(sql`SELECT id FROM tasks WHERE seq = ${ref.seq}`) : db.get<{ id: string }>(sql`SELECT id FROM tasks WHERE id = ${ref.id}`);
  if (!found) throw new BookmarkInputError(`関係するタスク ${"seq" in ref ? `#${ref.seq}` : ref.id} が見つかりません`);
  return found.id;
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
  const taskId = taskIdOf(input.task);
  const at = now.toISOString();
  const db = getDb();
  const state = input.state ?? null;
  db.run(sql`INSERT INTO bookmarks (title, url, note, open_when, state, state_at, phase, page_updated_on, shelf, entrance, task_id, created_at, created_by, updated_at, updated_by)
    VALUES (${input.title!}, ${url}, ${input.note ?? null}, ${input.openWhen ?? null}, ${state}, ${state === null ? null : at}, ${input.phase ?? "live"},
      ${input.pageUpdatedOn ?? null}, ${input.shelf ?? null}, ${input.entrance ? 1 : 0}, ${taskId}, ${at}, ${actor}, ${at}, ${actor})`);
  const id = db.get<{ id: number }>(sql`SELECT last_insert_rowid() AS id`)!.id;
  return { bookmark: getBookmark(id)!, existing: false };
}

/**
 * 直す(送った欄だけ)。owner を渡すと、その人(AI なら子の分も)が足した物だけを直せる。
 * URL をほかの行と同じにする直し方は断る。題名を空にすると URL の場所に戻す
 */
export function updateBookmark(id: number, raw: unknown, actor: string, opts: { owner?: string } = {}, now = new Date()): Bookmark {
  const cur = getBookmark(id, opts.owner);
  if (!cur) throw new BookmarkInputError(`ブックマーク ${id} が見つかりません`);
  const input = cleanBookmarkInput(raw, false);
  const url = input.url ?? cur.url;
  if (url !== cur.url) {
    const other = findBookmarkByUrl(url);
    if (other && other.id !== id) throw new BookmarkInputError(`この URL は既にブックマークにあります(${other.id}番)`);
  }
  const pick = <K extends keyof BookmarkInput & keyof Bookmark>(k: K) => (input[k] === undefined ? cur[k] : input[k]);
  const title = input.title === undefined ? cur.title : input.title || hostOf(url);
  const taskId = input.task === undefined ? cur.taskId : taskIdOf(input.task);
  // 状態を送った時は、同じ文でも書いた時刻を進める(確かめ直して、今も同じと書いた事になる)。空で消すと時刻も消す
  const state = pick("state");
  const stateAt = input.state === undefined ? cur.stateAt : state === null ? null : now.toISOString();
  getDb().run(sql`UPDATE bookmarks SET title = ${title}, url = ${url}, note = ${pick("note")}, open_when = ${pick("openWhen")}, state = ${state},
    state_at = ${stateAt}, phase = ${pick("phase")}, page_updated_on = ${pick("pageUpdatedOn")}, shelf = ${pick("shelf")},
    entrance = ${pick("entrance") ? 1 : 0}, task_id = ${taskId}, updated_at = ${now.toISOString()}, updated_by = ${actor} WHERE id = ${id}`);
  return getBookmark(id)!;
}

/**
 * そのタスクに結び付いた、owner の家族が足したブックマーク(しまった物を除く。#1018)。
 * 報告の時に AI へ返し、その場で状態を書き直させる(出し直したページの状態が、古いまま何日も残った)
 */
export function bookmarksForTask(taskId: string, owner: string): Bookmark[] {
  const rows = getDb().all<Row>(sql`SELECT * FROM bookmarks WHERE task_id = ${taskId} AND phase <> 'shelved' ORDER BY created_at DESC, id DESC`);
  return rows.filter((r) => owns(r.created_by, owner)).map(toBookmark);
}

export function deleteBookmark(id: number): boolean {
  return getDb().run(sql`DELETE FROM bookmarks WHERE id = ${id}`).changes > 0;
}

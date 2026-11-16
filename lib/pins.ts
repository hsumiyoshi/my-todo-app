import { and, asc, eq, isNotNull, notInArray } from "drizzle-orm";
import type { Actor } from "./auth";
import { getDb } from "./db";
import { tasks } from "./schema";
import { toApi, ValidationError, type Task } from "./tasks";

/**
 * ピン留め(#705): 人間が「いま手元に置いておきたい」タスクを、一時の作業台に置く。
 * 状態・担当・やる日は変えない(作業中は「いま手を動かしている」の意味なので、別に持つ)。AIに頼んだタスクにも付けられる。
 * - 付け外しは人間だけ。AIは付けも外しもしない(人間の作業台なので)
 * - 完了・Archive の間は効かない(ピンの列から消える)。取り消して開き直すと、ピンも戻る
 * - 付け外しは、タスクの更新に数えない(更新日時を変えず、履歴にも残さない)。停滞の数え方やAIへの知らせを動かさないため
 */

/** ピンが効かない置き場 */
export const UNPINNED_STATUSES = ["done", "archived"];

/** ピンの列に出す物。ホライズン・サイドバー・スマホのメニューが使う */
export interface PinnedItem {
  id: string;
  seq: number | null;
  title: string;
  status: string;
  assigneeType: string;
  pinnedAt: string;
}

/** ピンの列に出す上限。一時の作業台なので多くは置かない前提だが、置きすぎても画面が埋まらないようにする */
export const PIN_LIST_LIMIT = 30;

export function isPinned(t: { pinnedAt?: string | null; status: string }): boolean {
  return !!t.pinnedAt && !UNPINNED_STATUSES.includes(t.status);
}

/**
 * ピンを付ける・外す。付け直しても、最初に付けた時刻のまま(並びが動かない)。
 * 完了・Archive のタスクには付けられない(外すのはできる)
 */
export function setPinned(id: string, on: boolean, actor: Actor): Task | null {
  if (actor !== "human") throw new ValidationError("ピン留めは、人間だけが付け外しできます");
  const db = getDb();
  const row = db.select().from(tasks).where(eq(tasks.id, id)).get();
  if (!row) return null;
  if (on && UNPINNED_STATUSES.includes(row.status)) {
    throw new ValidationError("完了・Archive のタスクは、ピン留めできません");
  }
  const pinnedAt = on ? (row.pinnedAt ?? new Date().toISOString()) : null;
  if (pinnedAt !== row.pinnedAt) db.update(tasks).set({ pinnedAt }).where(eq(tasks.id, id)).run();
  return toApi({ ...row, pinnedAt });
}

/** 効いているピン(完了・Archive を除く)を、付けた順に返す */
export function pinnedTasks(limit = PIN_LIST_LIMIT): PinnedItem[] {
  return getDb()
    .select({
      id: tasks.id,
      seq: tasks.seq,
      title: tasks.title,
      status: tasks.status,
      assigneeType: tasks.assigneeType,
      pinnedAt: tasks.pinnedAt,
    })
    .from(tasks)
    .where(and(isNotNull(tasks.pinnedAt), notInArray(tasks.status, UNPINNED_STATUSES)))
    .orderBy(asc(tasks.pinnedAt), asc(tasks.seq))
    .limit(limit)
    .all() as PinnedItem[];
}

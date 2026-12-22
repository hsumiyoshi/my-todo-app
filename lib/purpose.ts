import { inArray } from "drizzle-orm";
import { getDb } from "./db";
import { planLabel } from "./planLabel";
import { planNotes } from "./planNotes";
import { tasks } from "./schema";

/**
 * 「何のためのタスクか」の1行(#1625)。AI の報告と質問の、題名の上に出す。
 * 人間は、報告を見て「これ何のタスク?」と聞き返していた(#1297)。題名と「何の話か」だけでは、目的が分からなかった。
 *
 * 出す物は、次の順で最初にある物。
 * 1. 計画のメモの「目的」(題名の【名前】の計画 → 親の計画 → 自分が親の計画)
 * 2. AI が報告・質問と一緒に書いた1行(tasks.purpose)
 * 3. 親のタスクの題名
 * どれも無ければ出さない
 */
export interface PurposeSource {
  id: string;
  title: string;
  parentId: string | null;
  purpose?: string | null;
}

export function purposeLines(rows: readonly PurposeSource[]): Map<string, string> {
  const out = new Map<string, string>();
  if (rows.length === 0) return out;
  const notes = planNotes();
  const parentIds = [...new Set(rows.flatMap((r) => (r.parentId ? [r.parentId] : [])))];
  const parents = new Map(
    parentIds.length
      ? getDb().select({ id: tasks.id, title: tasks.title }).from(tasks).where(inArray(tasks.id, parentIds)).all().map((p) => [p.id, p.title])
      : []
  );
  for (const r of rows) {
    const label = planLabel(r.title);
    const byLabel = label ? notes.get(`label:${label}`)?.purpose : "";
    const byParent = r.parentId ? notes.get(r.parentId) : undefined;
    const parentTitle = r.parentId ? parents.get(r.parentId) : undefined;
    const line =
      byLabel ||
      (byParent?.purpose ? `${byParent.name || parentTitle || ""}: ${byParent.purpose}`.replace(/^: /, "") : "") ||
      notes.get(r.id)?.purpose ||
      r.purpose ||
      (parentTitle ? `「${parentTitle}」の一部` : "");
    if (line) out.set(r.id, line);
  }
  return out;
}

/** タスクの id から(質問の一覧など、タスクの行を持たない所で使う) */
export function purposesOf(ids: readonly string[]): Map<string, string> {
  if (ids.length === 0) return new Map();
  return purposeLines(
    getDb()
      .select({ id: tasks.id, title: tasks.title, parentId: tasks.parentId, purpose: tasks.purpose })
      .from(tasks)
      .where(inArray(tasks.id, [...new Set(ids)]))
      .all()
  );
}

export const purposeLine = (row: PurposeSource): string | null => purposeLines([row]).get(row.id) ?? null;

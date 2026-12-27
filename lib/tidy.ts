/**
 * 報告に付ける「題名の案」と「合流した元のタスク」(#1743)。決まりは lib/topicRules.ts。
 * - 題名の案: 人間が書いた題名は AI が変えられない。案を報告に付け、人間が1回押すと直る。AI が作った題名は、その場で直す
 * - 合流した元のタスク: 合流先の報告で、人間が1回押すと、まとめて完了になる。閉じるのは人間だけ
 */
import { sql } from "drizzle-orm";
import type { Actor } from "./auth";
import { getDb } from "./db";
import { resolveTaskRef } from "./deps";
import type { TaskRow } from "./schema";
import { addNote, aiMayRename, getTask, isReportPending, revertStatus, updateTask, ValidationError, type Task } from "./tasks";
import { MERGED_MAX, parseTitleIdea, readTidy, type Tidy, type TidyView } from "./topicRules";

const CLOSED = ["done", "archived"];

/**
 * AI が渡した2つの欄を確かめる。rename は、AI がその場で直してよい題名(AI が作った物)。
 * もう閉じている元のタスクは、閉じる物が無いので数えない
 */
export function parseTidy(taskId: string, input: { title_idea?: unknown; merged_from?: unknown }): { tidy: Tidy; rename: string | null } | { error: string } {
  const task = getTask(taskId);
  const idea = parseTitleIdea(input.title_idea);
  if ("error" in idea) return idea;
  const title = task && idea.title !== task.title ? idea.title : null;
  const refs = input.merged_from ?? [];
  if (!Array.isArray(refs)) return { error: "merged_from は、元のタスクの番号の配列で渡してください(例 [12, 34])" };
  if (refs.length > MERGED_MAX) return { error: `merged_from は${MERGED_MAX}件までです` };
  const merged: string[] = [];
  for (const ref of refs) {
    const row = typeof ref === "number" || typeof ref === "string" ? resolveTaskRef(String(ref)) : null;
    if (!row) return { error: `merged_from のタスクが見つかりません: ${String(ref)}` };
    if (row.id === taskId) return { error: "merged_from に、報告するタスク自身は入れられません。合流した元のタスクだけを渡してください" };
    if (!CLOSED.includes(row.status) && !merged.includes(row.id)) merged.push(row.id);
  }
  const rename = title && task && aiMayRename(taskId) ? title : null;
  return { tidy: { ...(title && !rename ? { titleIdea: title } : {}), ...(merged.length ? { merged } : {}) }, rename };
}

/** 最新の報告に付いた物(もう使った物も含む) */
function latest(taskId: string): Tidy {
  const r = getDb().get<{ detail: string } | undefined>(
    sql`SELECT detail FROM activity_log WHERE task_id = ${taskId} AND action = 'comment' AND json_valid(detail) AND json_extract(detail, '$.kind') = 'report'
      ORDER BY created_at DESC, id DESC LIMIT 1`
  );
  return r ? readTidy((JSON.parse(r.detail) as { tidy?: unknown }).tidy) : {};
}

/** 画面に出す物。もう直した題名と、もう閉じたタスクは出さない。何も無ければ null */
export function tidyView(task: Pick<Task | TaskRow, "id" | "title">, tidy: Tidy = latest(task.id)): TidyView | null {
  const titleIdea = tidy.titleIdea && tidy.titleIdea !== task.title ? tidy.titleIdea : null;
  const merged = (tidy.merged ?? []).flatMap((id) => {
    const t = getTask(id);
    return t && !CLOSED.includes(t.status) ? [{ id: t.id, seq: t.seq, title: t.title }] : [];
  });
  return titleIdea || merged.length ? { titleIdea, merged } : null;
}

/**
 * タスクの窓に出す物。選ぶ前の報告では両方。先に「完了にする」を押した後は、まだ開いている元のタスクだけを出す
 * (押す所が消えると、元のタスクを1つずつ閉じる事になる)
 */
export function tidyForTask(task: Task): TidyView | null {
  if (isReportPending(task)) return tidyView(task);
  if (task.status !== "done" || !task.reportedAt) return null;
  const view = tidyView(task);
  return view?.merged.length ? { titleIdea: null, merged: view.merged } : null;
}

const humanOnly = (actor: Actor) => {
  if (actor !== "human") throw new ValidationError("題名の案を使う事と、まとめて完了にする事は、人間だけができます");
};

/** 報告に付いた題名の案に直す。画面が見ていた案と違えば断る(新しい報告で、案が替わっている) */
export function applyTitleIdea(taskId: string, seen: unknown, actor: Actor): Task {
  humanOnly(actor);
  const task = getTask(taskId);
  if (!task) throw new ValidationError("タスクが見つかりません");
  const idea = latest(taskId).titleIdea;
  if (!idea || seen !== idea) throw new ValidationError("題名の案が新しくなっています。読み直して、もう一度選んでください");
  return updateTask(taskId, { title: idea }, actor)!;
}

/**
 * 合流した元のタスクを、まとめて完了にする。画面に出ていた物(ids)だけを閉じる。
 * 報告に付いていない物が混じっていれば、1件も閉じない。閉じた物の id を返す(取り消しに使う)
 */
export function closeMerged(taskId: string, ids: unknown, actor: Actor): string[] {
  humanOnly(actor);
  const kept = getTask(taskId);
  if (!kept) throw new ValidationError("タスクが見つかりません");
  const listed = latest(taskId).merged ?? [];
  const wanted = Array.isArray(ids) ? [...new Set(ids)] : [];
  if (wanted.length === 0 || wanted.some((id) => typeof id !== "string" || !listed.includes(id))) {
    throw new ValidationError("合流した元のタスクが新しくなっています。読み直して、もう一度押してください");
  }
  return getDb().transaction(() => {
    const closed: string[] = [];
    for (const id of wanted as string[]) {
      const t = getTask(id);
      if (!t || CLOSED.includes(t.status)) continue;
      // 報告待ちの物も、人間が完了にすると「完了にする」を選んだ扱いになる(#459)
      updateTask(id, { status: "done" }, actor);
      addNote(id, `🔗 #${kept.seq}「${kept.title}」に合流したので、まとめて完了にした`, actor);
      closed.push(id);
    }
    return closed;
  });
}

/** まとめて完了にした物を、元に戻す(押し間違い)。途中で動いた物は、そのままにする */
export function reopenMerged(taskId: string, ids: unknown, actor: Actor): string[] {
  humanOnly(actor);
  const listed = latest(taskId).merged ?? [];
  const wanted = (Array.isArray(ids) ? [...new Set(ids)] : []).filter((id): id is string => typeof id === "string" && listed.includes(id));
  return getDb().transaction(() => wanted.filter((id) => getTask(id)?.status === "done" && !!revertStatus(id, actor, "done")));
}

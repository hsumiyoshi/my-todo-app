/**
 * 報告に付ける「題名の案」と「合流した元のタスク」(#1743)。決まりは lib/topicRules.ts。
 * - 題名の案: 人間が書いた題名は AI が変えられない。案を報告に付け、人間が1回押すと直る。AI が作った題名は、その場で直す
 * - 合流した元のタスク: 合流先の報告で、人間が1回押すと、まとめて完了になる。閉じるのは人間だけ
 */
import { sql } from "drizzle-orm";
import type { Actor } from "./auth";
import { getDb } from "./db";
import { dependentsOf, prerequisitesOf, resolveTaskRef, setPrerequisites } from "./deps";
import { planLabel } from "./planLabel";
import type { TaskRow } from "./schema";
import { addNote, aiMayRename, getTask, isReportPending, logActivity, revertStatus, updateTask, ValidationError, type Task } from "./tasks";
import { MERGED_MAX, parseTitleIdea, readTidy, type Tidy, type TidyView } from "./topicRules";

const CLOSED = ["done", "archived"];

/**
 * AI が渡した2つの欄を確かめる。rename は、AI がその場で直してよい題名(AI が作った物)。
 * もう閉じている元のタスクは、閉じる物が無いので数えない。
 * 今の題名の頭に計画の【名前】があり、案に無ければ、引き継ぐ(落とすと、知らせ無しで計画から外れる)
 */
export function parseTidy(taskId: string, input: { title_idea?: unknown; merged_from?: unknown }): { tidy: Tidy; rename: string | null } | { error: string } {
  const task = getTask(taskId);
  const idea = parseTitleIdea(input.title_idea);
  if ("error" in idea) return idea;
  const label = task && planLabel(task.title);
  const named = idea.title && label && !planLabel(idea.title) ? `【${label}】${idea.title}` : idea.title;
  const title = task && named !== task.title ? named : null;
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
  return { tidy: { ...(title && !rename ? { titleIdea: title } : {}), ...(input.merged_from !== undefined && input.merged_from !== null ? { merged } : {}) }, rename };
}

/**
 * 報告に付いた物(もう使った物も含む)。
 * - 題名の案: 最新の報告の物だけ。話はその後も変わるので、古い案は出さない
 * - 合流した元のタスク: 最後に merged_from を書いた報告の物。「続けて依頼する」の後の報告に書き忘れても、
 *   元のタスクが知らせ無しで開いたまま残らないように、引き継ぐ(36回目のレビュー)。やめる時は、空の並びを渡す
 */
function latest(taskId: string): Tidy {
  const read = (only: ReturnType<typeof sql>) => {
    const r = getDb().get<{ detail: string } | undefined>(
      sql`SELECT detail FROM activity_log WHERE task_id = ${taskId} AND action = 'comment' AND json_valid(detail) AND json_extract(detail, '$.kind') = 'report' ${only}
        ORDER BY created_at DESC, id DESC LIMIT 1`
    );
    return r ? readTidy((JSON.parse(r.detail) as { tidy?: unknown }).tidy) : {};
  };
  const { titleIdea } = read(sql``);
  const { merged } = read(sql`AND json_extract(detail, '$.tidy.merged') IS NOT NULL`);
  return { ...(titleIdea ? { titleIdea } : {}), ...(merged ? { merged } : {}) };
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
 * タスクの窓に出す物。選ぶ前の報告では両方。返した後(完了にする・続けて依頼する・自分で続ける)は、
 * まだ開いている元のタスクだけを出す(押す所が消えると、元のタスクを1つずつ閉じる事になる)
 */
export function tidyForTask(task: Task): TidyView | null {
  if (isReportPending(task)) return tidyView(task);
  if (task.status === "archived") return null;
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
 * 元のタスクの後ろで待っていた物に、合流先も待たせる。閉じただけだと、まだ決まっていないのに前提が済んだ事になり、動き出す。
 * 合流先のほうが相手を待っている時は、足すと輪になるので、そのままにする。足した物は、取り消しに使うので元のタスクに記録する
 */
function passDependents(from: Task, kept: Task, closing: Set<string>, actor: Actor) {
  const moved: string[] = [];
  for (const d of dependentsOf(from.id)) {
    if (d.id === kept.id || closing.has(d.id) || CLOSED.includes(d.status)) continue;
    const now = prerequisitesOf(d.id).map((p) => p.id);
    if (now.includes(kept.id)) continue;
    try {
      setPrerequisites(d.id, [...now, kept.id], actor);
      moved.push(d.id);
    } catch (e) {
      if (!(e instanceof ValidationError)) throw e;
    }
  }
  if (moved.length) logActivity(from.id, actor, "deps", { text: `🔗 このタスクを待っていた${moved.length}件は、#${kept.seq} も待つ形にした`, passedTo: kept.id, moved });
}

/** 閉じた時に足した前提を、取り消しで外す */
function takeBackDependents(fromId: string, keptId: string, actor: Actor) {
  const r = getDb().get<{ moved: string } | undefined>(
    sql`SELECT json_extract(detail, '$.moved') AS moved FROM activity_log WHERE task_id = ${fromId} AND action = 'deps' AND json_extract(detail, '$.passedTo') = ${keptId}
      ORDER BY created_at DESC, id DESC LIMIT 1`
  );
  for (const id of r ? (JSON.parse(r.moved) as string[]) : []) {
    const now = getTask(id) ? prerequisitesOf(id).map((p) => p.id) : [];
    if (now.includes(keptId)) setPrerequisites(id, now.filter((p) => p !== keptId), actor);
  }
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
  return closeInto(kept, wanted as string[], actor);
}

/** 元のタスク(ids)を、合流先(kept)へまとめて完了にする。秘書の「合流する」の案(#1754)も、ここを通る */
export function closeInto(kept: Task, ids: string[], actor: Actor): string[] {
  humanOnly(actor);
  return getDb().transaction(() => {
    const closed: string[] = [];
    for (const id of ids) {
      const t = getTask(id);
      if (!t || CLOSED.includes(t.status)) continue;
      passDependents(t, kept, new Set(ids), actor);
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
  return reopenFrom(taskId, wanted, actor);
}

/** closeInto の取り消し。戻した物の id を返す */
export function reopenFrom(keptId: string, ids: string[], actor: Actor): string[] {
  humanOnly(actor);
  return getDb().transaction(() =>
    ids.filter((id) => {
      if (getTask(id)?.status !== "done" || !revertStatus(id, actor, "done")) return false;
      takeBackDependents(id, keptId, actor);
      return true;
    })
  );
}

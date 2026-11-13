import { eq, inArray } from "drizzle-orm";
import { getDb } from "./db";
import { tasks, type TaskRow } from "./schema";
import type { Actor } from "./auth";
import { addComment, createTask, getChildren, isReportPending, toApi, updateTask, ValidationError, type Task } from "./tasks";
import { dependentsOf, prerequisitesOf, setPrerequisites } from "./deps";
import { STEPS_LABEL, stepsNumbered } from "./stepRules";

/**
 * 一覧で選んだタスクをまとめる(#397)。人間だけが使う。
 * - 同じ物として1つにする(mergeTasks): 残す1件に、ほかの説明・タグ・リンクを写し、締切は早い方にする。ほかは「#N に統合」と書いて Archive する
 * - 計画として束ねる(bundleTasks): 新しい計画(親タスク)か、走っている計画の親の子にする。どのタスクも残る
 * 関連するだけの物を1件に混ぜると、別々の「次にすること」が混ざって進んだ所が分からなくなる。だから2つを分けた
 */

/** 1回にまとめられる件数 */
export const MERGE_MAX = 10;

/** まとめられない状態。済み・Archive は終わった物、判断待ちはAIの質問に答えるまで動かさない */
const LOCKED: Record<string, string> = { done: "済み", archived: "Archive", waiting: "判断待ち" };

function load(ids: string[]): TaskRow[] {
  const rows = getDb().select().from(tasks).where(inArray(tasks.id, ids)).all();
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => {
    const r = byId.get(id);
    if (!r) throw new ValidationError(`タスクが見つかりません: ${id}`);
    return r;
  });
}

/** まとめてよいか。AI担当は、AIが作業や質問を続けている途中かもしれないので選べない */
function assertMovable(r: TaskRow) {
  const ref = `#${r.seq}`;
  if (LOCKED[r.status]) throw new ValidationError(`${ref} は${LOCKED[r.status]}なので、まとめられません`);
  // 報告待ち(#459)は、まとめると選ぶ前の報告が消える。先に報告を選ぶ
  if (isReportPending(r)) throw new ValidationError(`${ref} は報告待ちなので、まとめられません(先に報告を選んでください)`);
  if (r.assigneeType === "ai") throw new ValidationError(`${ref} はAI担当なので、まとめられません`);
}

function uniqueIds(raw: unknown, min: number): string[] {
  if (!Array.isArray(raw) || raw.some((x) => typeof x !== "string" || !x)) throw new ValidationError("ids はタスクIDの配列で送ってください");
  const ids = [...new Set(raw as string[])];
  if (ids.length < min) throw new ValidationError(`まとめるには${min}件以上を選んでください`);
  if (ids.length > MERGE_MAX) throw new ValidationError(`1回にまとめられるのは${MERGE_MAX}件までです`);
  return ids;
}

const parseList = (v: string | null): string[] => {
  try {
    const a = v ? JSON.parse(v) : [];
    return Array.isArray(a) ? a.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};

/** 早い方の日付(無い物は数えない) */
const earliest = (dates: (string | null)[]): string | null =>
  dates.filter((d): d is string => !!d).sort()[0] ?? null;

/**
 * 同じ物として1つにする。keepId を残し、ids のほかを統合して Archive する。
 * 写す物: 説明(「#N から統合」の見出しを付けて末尾に)・タグ・リンク・締切(早い方)・優先度(高い方)・子タスク・前提のつながり
 */
export function mergeTasks(keepId: unknown, rawIds: unknown, actor: Actor): { kept: Task; merged: Task[] } {
  if (typeof keepId !== "string" || !keepId) throw new ValidationError("keepId(残すタスク)を送ってください");
  const ids = uniqueIds(rawIds, 2);
  if (!ids.includes(keepId)) throw new ValidationError("残すタスクは、選んだ中から選んでください");
  const rows = load(ids);
  rows.forEach(assertMovable);
  const keep = rows.find((r) => r.id === keepId)!;
  const others = rows.filter((r) => r.id !== keepId);

  // 統合する物の手順(#666)は、説明の「#N から統合」の下に、番号つきで残す(残す1件の手順は、そのまま)
  const notes = others.map((o) => {
    const steps = parseList(o.steps);
    return [`---`, `#${o.seq} から統合: ${o.title}`, steps.length ? `${STEPS_LABEL}:\n${stepsNumbered(steps)}` : "", o.description?.trim() ?? ""].filter(Boolean).join("\n");
  });
  const description = [keep.description?.trim() ?? "", ...notes].filter(Boolean).join("\n\n");
  const tags = [...new Set(rows.flatMap((r) => parseList(r.tags)))];
  const links = [...new Set(rows.flatMap((r) => parseList(r.links)))];
  const priorities = rows.map((r) => r.priority).filter((p): p is number => p !== null);
  const dueDate = earliest(rows.map((r) => r.dueDate));
  const otherIds = new Set(others.map((o) => o.id));
  // 残す1件が、統合する物の子なら、その親(統合する物)の上へ付け替える(Archive した親の下に残さない)
  const parentOfKeep = keep.parentId && otherIds.has(keep.parentId) ? rows.find((r) => r.id === keep.parentId)!.parentId : undefined;

  const db = getDb();
  db.transaction(() => {
    updateTask(
      keep.id,
      {
        description,
        tags,
        links,
        ...(dueDate !== keep.dueDate ? { dueDate: dueDate ?? "" } : {}),
        ...(priorities.length ? { priority: Math.min(...priorities) } : {}),
        ...(parentOfKeep !== undefined ? { parentId: parentOfKeep && !otherIds.has(parentOfKeep) ? parentOfKeep : "" } : {}),
      },
      actor
    );
    // 前提のつながりを、残す1件へ付け替える(統合した物を待っていた物が、Archive で待ちを解かれないように)
    for (const o of others) {
      for (const d of dependentsOf(o.id)) {
        if (d.id === keep.id || otherIds.has(d.id)) continue;
        const next = prerequisitesOf(d.id).map((p) => p.id).filter((p) => !otherIds.has(p));
        setPrerequisites(d.id, next.includes(keep.id) ? next : [...next, keep.id], actor);
      }
    }
    // 残す1件の前提: 自分の前提と、統合した物の前提(統合した物どうし・自分は除く)
    const mine = prerequisitesOf(keep.id).map((p) => p.id);
    const wanted = [...new Set([...mine, ...others.flatMap((o) => prerequisitesOf(o.id).map((p) => p.id))])].filter((p) => p !== keep.id && !otherIds.has(p));
    if (wanted.length !== mine.length || mine.some((p) => !wanted.includes(p))) setPrerequisites(keep.id, wanted, actor);
    for (const o of others) {
      // 子タスクは、残す1件の子に移す(親が Archive されて、子が計画から外れないように)
      for (const c of getChildren(o.id)) if (c.id !== keep.id && !otherIds.has(c.id)) updateTask(c.id, { parentId: keep.id }, actor);
      updateTask(o.id, { status: "archived" }, actor);
      addComment(o.id, `#${keep.seq}「${keep.title}」に統合しました`, actor);
    }
    addComment(keep.id, `統合しました: ${others.map((o) => `#${o.seq}「${o.title}」`).join("、")}`, actor);
  });
  const fresh = (id: string) => toApi(db.select().from(tasks).where(eq(tasks.id, id)).get()!);
  return { kept: fresh(keep.id), merged: others.map((o) => fresh(o.id)) };
}

/**
 * 計画として束ねる。parentId を渡せばその計画の子に、title を渡せば新しい計画(親タスク)を作って子にする。
 * 新しい計画のプロジェクトは、選んだ物がみな同じプロジェクトならそれにする
 */
export function bundleTasks(rawIds: unknown, target: { parentId?: unknown; title?: unknown }, actor: Actor): { parent: Task; children: Task[] } {
  const ids = uniqueIds(rawIds, 1);
  const rows = load(ids);
  rows.forEach(assertMovable);
  const db = getDb();
  let parentId: string;
  const children = db.transaction(() => {
    if (typeof target.parentId === "string" && target.parentId) {
      const [p] = load([target.parentId]);
      if (p.status === "done" || p.status === "archived") throw new ValidationError(`計画 #${p.seq} は${LOCKED[p.status]}なので、入れられません`);
      parentId = p.id;
    } else if (typeof target.title === "string" && target.title.trim()) {
      const projects = [...new Set(rows.map((r) => r.project))];
      const created = createTask(
        { title: target.title.trim(), status: "todo", ...(projects.length === 1 && projects[0] ? { project: projects[0] } : {}) },
        actor
      );
      parentId = created.id;
    } else {
      throw new ValidationError("束ねる先(計画の parentId か、新しい計画の title)を送ってください");
    }
    // 計画の親そのものは子にしない
    return rows.filter((r) => r.id !== parentId).map((r) => updateTask(r.id, { parentId }, actor)!);
  });
  return { parent: toApi(db.select().from(tasks).where(eq(tasks.id, parentId!)).get()!), children };
}

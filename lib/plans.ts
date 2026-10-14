import { and, asc, inArray, isNotNull, ne, notInArray } from "drizzle-orm";
import { getDb } from "./db";
import { tasks, type TaskRow } from "./schema";

/**
 * 計画 = サブタスクを持つタスク。段 = そのサブタスク(作った順)。
 * Archive した段は数えない(やめた段で「3/8」のように分母が膨らまないため)。
 * 新しい表を作らず親子で持つのは、AIが既存の create_task(parentId)だけで登録でき、
 * タスク詳細のサブタスク一覧もそのまま計画の中身として使えるため(#214)
 */

type Step = Pick<TaskRow, "id" | "seq" | "title" | "status" | "parentId" | "assigneeType" | "assigneeId" | "claimedBy" | "dueDate" | "scheduledDate" | "createdAt">;

export interface PlanStep {
  id: string;
  seq: number | null;
  title: string;
  /** 何段目か(1始まり) */
  step: number;
  status: string;
  assigneeType: string | null;
  assigneeId: string | null;
  claimedBy: string | null;
  dueDate: string | null;
  scheduledDate: string | null;
}

export interface RunningPlan {
  id: string;
  seq: number | null;
  title: string;
  dueDate: string | null;
  total: number;
  done: number;
  /** まだ済んでいない最初の段 */
  next: PlanStep | null;
}

const isDone = (s: string) => s === "done";

/** 親ごとの段(Archive を除き、作った順) */
function stepsOf(parentIds: string[]): Map<string, Step[]> {
  const out = new Map<string, Step[]>();
  if (!parentIds.length) return out;
  const rows = getDb()
    .select({
      id: tasks.id,
      seq: tasks.seq,
      title: tasks.title,
      status: tasks.status,
      parentId: tasks.parentId,
      assigneeType: tasks.assigneeType,
      assigneeId: tasks.assigneeId,
      claimedBy: tasks.claimedBy,
      dueDate: tasks.dueDate,
      scheduledDate: tasks.scheduledDate,
      createdAt: tasks.createdAt,
    })
    .from(tasks)
    .where(and(inArray(tasks.parentId, parentIds), ne(tasks.status, "archived")))
    .orderBy(asc(tasks.createdAt), asc(tasks.seq))
    .all();
  for (const r of rows) out.set(r.parentId!, [...(out.get(r.parentId!) ?? []), r]);
  return out;
}

/** 段のタスクが、その計画の何段目か(一覧の「計画名 4/7」の札に使う)。Archive した段は数えない */
export function stepPositions(parentIds: string[]): Map<string, { step: number; total: number }> {
  const out = new Map<string, { step: number; total: number }>();
  for (const steps of stepsOf([...new Set(parentIds)]).values())
    steps.forEach((s, i) => out.set(s.id, { step: i + 1, total: steps.length }));
  return out;
}

/**
 * 走っている計画: 済んでも Archive してもいない親タスクのうち、済んでいない段が残る物。
 * 並びは、次の段の締切が近い順 → 計画を作った順
 */
export function runningPlans(): RunningPlan[] {
  const db = getDb();
  const parentIds = db
    .selectDistinct({ id: tasks.parentId })
    .from(tasks)
    .where(and(isNotNull(tasks.parentId), ne(tasks.status, "archived")))
    .all()
    .map((r) => r.id!);
  if (!parentIds.length) return [];
  const parents = db
    .select()
    .from(tasks)
    .where(and(inArray(tasks.id, parentIds), notInArray(tasks.status, ["done", "archived"])))
    .orderBy(asc(tasks.createdAt))
    .all();
  const steps = stepsOf(parents.map((p) => p.id));
  const plans: RunningPlan[] = [];
  for (const p of parents) {
    const list = steps.get(p.id) ?? [];
    const done = list.filter((s) => isDone(s.status)).length;
    if (!list.length || done === list.length) continue;
    const i = list.findIndex((s) => !isDone(s.status));
    const n = list[i];
    plans.push({
      id: p.id,
      seq: p.seq,
      title: p.title,
      dueDate: p.dueDate,
      total: list.length,
      done,
      next: {
        id: n.id,
        seq: n.seq,
        title: n.title,
        step: i + 1,
        status: n.status,
        assigneeType: n.assigneeType,
        assigneeId: n.assigneeId,
        claimedBy: n.claimedBy,
        dueDate: n.dueDate,
        scheduledDate: n.scheduledDate,
      },
    });
  }
  const dueOf = (pl: RunningPlan) => pl.next?.dueDate ?? pl.dueDate ?? "9999";
  return plans.sort((a, b) => dueOf(a).localeCompare(dueOf(b)));
}

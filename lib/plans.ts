import { and, asc, inArray, isNotNull, isNull, like, ne } from "drizzle-orm";
import { getDb } from "./db";
import { taskDeps, tasks, type TaskRow } from "./schema";

/**
 * 走っている計画を、今あるタスクから見つける(#214 → #227)。
 * 計画を登録する手間をなくすため、次の3つの形を計画とみなす。どれも Archive したタスクは数えない。
 * - 親子: サブタスクを持つタスク。段はそのサブタスク(作った順)
 * - 題名の頭の【名前】: 同じ【名前】で始まるタスクの集まり(AIが「【家族NISA】T5 …」のように付けている)
 * - 前提のつながり: 前提(依存関係)でつながったタスクの集まり。上の2つに入らない物だけ
 * 繰り返しのタスクは段に入れない(毎回できる完了が、計画の進み具合を水増しするため)。
 * 計画の中で、まだ済んでいないタスクが1つ以上あり、全部で2件以上ある物を「走っている」とする
 */

type Row = Pick<
  TaskRow,
  "id" | "seq" | "title" | "status" | "parentId" | "assigneeType" | "assigneeId" | "claimedBy" | "dueDate" | "scheduledDate" | "createdAt" | "recur" | "recurFrom"
>;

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
  /** 済んでいない前提がある */
  blocked: boolean;
}

export interface RunningPlan {
  /** 画面のキー。親子は親のID、【名前】は "label:名前"、前提のつながりは "deps:<最初の番号>" */
  key: string;
  kind: "parent" | "label" | "deps";
  title: string;
  /** 親子の時の親タスク(題名を押すと開く) */
  parentId: string | null;
  parentSeq: number | null;
  dueDate: string | null;
  total: number;
  done: number;
  /** 次にやる段: 前提が済んでいる、まだ済んでいない段のうち、締切が近い物 */
  next: PlanStep | null;
  /** 段の一覧(作った順) */
  steps: PlanStep[];
}

const columns = {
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
  recur: tasks.recur,
  recurFrom: tasks.recurFrom,
};

const isDone = (s: string) => s === "done";
const isRecurring = (r: Row) => !!r.recur || !!r.recurFrom;
const byCreated = (a: Row, b: Row) => a.createdAt.localeCompare(b.createdAt) || (a.seq ?? 0) - (b.seq ?? 0);

/** 題名の頭の【名前】。無ければ null */
export function planLabel(title: string): string | null {
  const m = /^【([^】]{1,30})】/.exec(title.trim());
  return m ? m[1].trim() || null : null;
}

/** 親ごとの段(Archive を除き、作った順) */
function stepsOf(parentIds: string[]): Map<string, Row[]> {
  const out = new Map<string, Row[]>();
  if (!parentIds.length) return out;
  const rows = getDb()
    .select(columns)
    .from(tasks)
    .where(and(inArray(tasks.parentId, parentIds), ne(tasks.status, "archived")))
    .orderBy(asc(tasks.createdAt), asc(tasks.seq))
    .all();
  for (const r of rows) out.set(r.parentId!, [...(out.get(r.parentId!) ?? []), r]);
  return out;
}

/** 段のタスクが、親子の計画の何段目か(一覧の「計画名 4/7」の札に使う)。Archive した段は数えない */
export function stepPositions(parentIds: string[]): Map<string, { step: number; total: number }> {
  const out = new Map<string, { step: number; total: number }>();
  for (const steps of stepsOf([...new Set(parentIds)]).values())
    steps.forEach((s, i) => out.set(s.id, { step: i + 1, total: steps.length }));
  return out;
}

/** 段の並びから計画を組み立てる。走っていない(全部済み・1件だけ)なら null */
function build(key: string, kind: RunningPlan["kind"], title: string, list: Row[], prereq: Map<string, string[]>, statusOf: Map<string, string>, parent?: Row): RunningPlan | null {
  if (list.length < 2 && kind !== "parent") return null;
  const done = list.filter((s) => isDone(s.status)).length;
  if (!list.length || done === list.length) return null;
  const steps: PlanStep[] = list.map((n, i) => ({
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
    blocked: (prereq.get(n.id) ?? []).some((p) => {
      const st = statusOf.get(p);
      return st !== undefined && st !== "done" && st !== "archived";
    }),
  }));
  const open = steps.filter((s) => !isDone(s.status));
  // 親子は作った順の最初の段。それ以外は、前提の済んだ段のうち締切が近い物(同じなら作った順)
  const ready = kind === "parent" ? open : open.filter((s) => !s.blocked);
  const pool = ready.length ? ready : open;
  const next =
    kind === "parent"
      ? pool[0]
      : [...pool].sort((a, b) => (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") || a.step - b.step)[0];
  const dues = list.map((s) => s.dueDate).filter((d): d is string => !!d);
  return {
    key,
    kind,
    title,
    parentId: parent?.id ?? null,
    parentSeq: parent?.seq ?? null,
    dueDate: parent?.dueDate ?? (dues.length ? dues.sort().at(-1)! : null),
    total: list.length,
    done,
    next: next ?? null,
    steps,
  };
}

/** 走っている計画。並びは、次の段の締切が近い順 */
export function runningPlans(): RunningPlan[] {
  const db = getDb();
  const plans: RunningPlan[] = [];
  const used = new Set<string>();

  // 前提(依存関係)。段の「前提待ち」と、前提のつながりの計画に使う
  const deps = db.select({ taskId: taskDeps.taskId, dependsOn: taskDeps.dependsOn }).from(taskDeps).all();
  const prereq = new Map<string, string[]>();
  for (const d of deps) prereq.set(d.taskId, [...(prereq.get(d.taskId) ?? []), d.dependsOn]);
  const depIds = [...new Set(deps.flatMap((d) => [d.taskId, d.dependsOn]))];

  // 1) 親子
  const parentIds = db
    .selectDistinct({ id: tasks.parentId })
    .from(tasks)
    .where(and(isNotNull(tasks.parentId), ne(tasks.status, "archived")))
    .all()
    .map((r) => r.id!);
  const parents = parentIds.length
    ? db
        .select(columns)
        .from(tasks)
        .where(and(inArray(tasks.id, parentIds), ne(tasks.status, "done"), ne(tasks.status, "archived")))
        .all()
    : [];
  const children = stepsOf(parents.map((p) => p.id));

  // 2) 題名の頭の【名前】(繰り返しは除く)
  const labeled = db
    .select(columns)
    .from(tasks)
    .where(and(like(tasks.title, "【%"), ne(tasks.status, "archived"), isNull(tasks.recur), isNull(tasks.recurFrom)))
    .all();

  // 3) 前提でつながったタスク
  const depRows = depIds.length ? db.select(columns).from(tasks).where(and(inArray(tasks.id, depIds), ne(tasks.status, "archived"))).all() : [];

  const statusOf = new Map<string, string>();
  for (const r of [...parents, ...[...children.values()].flat(), ...labeled, ...depRows]) statusOf.set(r.id, r.status);

  for (const p of parents) {
    const list = children.get(p.id) ?? [];
    const plan = build(p.id, "parent", p.title, list, prereq, statusOf, p);
    if (!plan) continue;
    plans.push(plan);
    used.add(p.id);
    for (const s of list) used.add(s.id);
  }

  const groups = new Map<string, Row[]>();
  for (const r of labeled) {
    if (used.has(r.id)) continue;
    const label = planLabel(r.title);
    if (!label) continue;
    groups.set(label, [...(groups.get(label) ?? []), r]);
  }
  for (const [label, list] of groups) {
    const plan = build(`label:${label}`, "label", label, list.sort(byCreated), prereq, statusOf);
    if (!plan) continue;
    plans.push(plan);
    for (const s of list) used.add(s.id);
  }

  // 前提のつながり: 上の2つに入らず、繰り返しでないタスクを、前提の線で束ねる
  const pool = new Map(depRows.filter((r) => !used.has(r.id) && !isRecurring(r)).map((r) => [r.id, r]));
  const adj = new Map<string, string[]>();
  for (const d of deps) {
    if (!pool.has(d.taskId) || !pool.has(d.dependsOn)) continue;
    adj.set(d.taskId, [...(adj.get(d.taskId) ?? []), d.dependsOn]);
    adj.set(d.dependsOn, [...(adj.get(d.dependsOn) ?? []), d.taskId]);
  }
  const seen = new Set<string>();
  for (const id of pool.keys()) {
    if (seen.has(id) || !adj.has(id)) continue;
    const comp: Row[] = [];
    const stack = [id];
    seen.add(id);
    while (stack.length) {
      const cur = stack.pop()!;
      comp.push(pool.get(cur)!);
      for (const nb of adj.get(cur) ?? [])
        if (!seen.has(nb)) {
          seen.add(nb);
          stack.push(nb);
        }
    }
    comp.sort(byCreated);
    // 名前は、ほかの段の前提になっていない段(最後に来る段)の題名
    const isPrereqOfSomeone = new Set(deps.filter((d) => pool.has(d.taskId)).map((d) => d.dependsOn));
    const goal = comp.filter((r) => !isPrereqOfSomeone.has(r.id)).at(-1) ?? comp.at(-1)!;
    const plan = build(`deps:${comp[0].seq ?? comp[0].id}`, "deps", goal.title, comp, prereq, statusOf);
    if (plan) plans.push(plan);
  }

  const dueOf = (pl: RunningPlan) => pl.next?.dueDate ?? pl.dueDate ?? "9999";
  return plans.sort((a, b) => dueOf(a).localeCompare(dueOf(b)) || a.title.localeCompare(b.title));
}

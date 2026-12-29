import { and, asc, inArray, isNotNull, isNull, like, ne, sql } from "drizzle-orm";
import { getDb } from "./db";
import { planLabel } from "./planLabel";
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
  | "id"
  | "seq"
  | "title"
  | "status"
  | "parentId"
  | "assigneeType"
  | "assigneeId"
  | "claimedBy"
  | "dueDate"
  | "scheduledDate"
  | "createdAt"
  | "recur"
  | "recurFrom"
  | "reportedAt"
  | "reportedBy"
  | "waitingFor"
  | "updatedAt"
>;

/**
 * 段が、誰の何を待って止まっているか(#1122 の C「計画の現在地」)。
 * report = AI が報告し、人間が選ぶのを待っている / question = AI の質問に、人間が答えるのを待っている(判断待ち) /
 * other = ほかの人や会社の返事を待っている(他者待ち)/ morning = 夜に来たので、朝に届く(#1748。holdPlans が付ける)。止まっていなければ null
 */
export type WaitingOn = "report" | "question" | "other" | "morning";
export function waitingOnOf(r: Pick<Row, "status" | "reportedAt" | "waitingFor">): WaitingOn | null {
  if (r.status === "done" || r.status === "archived") return null;
  if (r.status === "doing" && r.reportedAt) return "report";
  if (r.status === "waiting") return "question";
  if (r.waitingFor) return "other";
  return null;
}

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
  /** 済んでいない前提の番号(ID)。この段の前提が、どれで解けるかを見る(#878) */
  openPrereqs: string[];
  /** 誰の何を待って止まっているか(#1122 の C)。止まっていなければ null */
  waitingOn: WaitingOn | null;
  /** 他者待ちの時の、待っている相手 */
  waitingFor: string | null;
  /** 報告待ちの時の、報告した時刻と報告した AI(#1524。計画カードに「事業AI が今日報告」と出す)。報告待ちでなければ null */
  reportedAt: string | null;
  reportedBy: string | null;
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
  /** その次の段(#878): 次の段が済むと始められる段。ホームで「次」と並べ、少し先を見せる */
  after: PlanStep | null;
  /** 段の一覧(作った順) */
  steps: PlanStep[];
  /**
   * 計画の現在地(#1122 の C)。止まっている段(あなたの番 → 他者待ちの順)と、計画のどれかが最後に動いた時刻。
   * 間が空いても、どこで止まっていて、どれだけ動いていないかが分かるように
   */
  stuck: PlanStep[];
  lastMovedAt: string | null;
}

/** 完了した後のやり取りの途中(#1816)は、作業は済んでいるので、済んだタスクに数える */
const settledStatus = sql<string>`CASE WHEN ${tasks.talk} IS NOT NULL THEN 'done' ELSE ${tasks.status} END`;

const columns = {
  id: tasks.id,
  seq: tasks.seq,
  title: tasks.title,
  status: settledStatus,
  parentId: tasks.parentId,
  assigneeType: tasks.assigneeType,
  assigneeId: tasks.assigneeId,
  claimedBy: tasks.claimedBy,
  dueDate: tasks.dueDate,
  scheduledDate: tasks.scheduledDate,
  createdAt: tasks.createdAt,
  recur: tasks.recur,
  recurFrom: tasks.recurFrom,
  reportedAt: tasks.reportedAt,
  reportedBy: tasks.reportedBy,
  waitingFor: tasks.waitingFor,
  updatedAt: tasks.updatedAt,
};

const isDone = (s: string) => s === "done";
const isRecurring = (r: Row) => !!r.recur || !!r.recurFrom;
const byCreated = (a: Row, b: Row) => a.createdAt.localeCompare(b.createdAt) || (a.seq ?? 0) - (b.seq ?? 0);

export { planLabel };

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

/**
 * 夜の間に預かっている段(#1748)を、「あなたの番」にしない。人間の画面へ返す時だけに使う。
 * 計画のカードの「あなたの番: 質問に答える」から、夜の質問が見えていた(36回目のレビュー)
 */
export function holdPlans<T extends RunningPlan>(plans: T[], held: ReadonlySet<string>): T[] {
  if (held.size === 0) return plans;
  const hold = (s: PlanStep): PlanStep =>
    held.has(s.id) && (s.waitingOn === "report" || s.waitingOn === "question") ? { ...s, waitingOn: "morning", reportedAt: null, reportedBy: null } : s;
  return plans.map((p) => {
    const steps = p.steps.map(hold);
    return { ...p, steps, next: p.next && hold(p.next), after: p.after && hold(p.after), stuck: stuckSteps(steps) };
  });
}

/** 段の並びから計画を組み立てる。走っていない(全部済み・1件だけ)なら null */
/** 止まっている段。あなたの番(報告・質問)を先に、他者待ちを後に。同じ中は段の順 */
export function stuckSteps(steps: PlanStep[]): PlanStep[] {
  const rank: Record<WaitingOn, number> = { report: 0, question: 0, other: 1, morning: 2 };
  return steps.filter((s) => s.waitingOn !== null).sort((a, b) => rank[a.waitingOn!] - rank[b.waitingOn!] || a.step - b.step);
}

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
    blocked: false,
    openPrereqs: (prereq.get(n.id) ?? []).filter((p) => {
      const st = statusOf.get(p);
      return st !== undefined && st !== "done" && st !== "archived";
    }),
    waitingOn: waitingOnOf(n),
    waitingFor: waitingOnOf(n) === "other" ? n.waitingFor : null,
    reportedAt: waitingOnOf(n) === "report" ? n.reportedAt : null,
    reportedBy: waitingOnOf(n) === "report" ? n.reportedBy : null,
  }));
  for (const s of steps) s.blocked = s.openPrereqs.length > 0;
  const open = steps.filter((s) => !isDone(s.status));
  // 親子は作った順の最初の段。それ以外は、前提の済んだ段のうち締切が近い物(同じなら作った順)
  const ready = kind === "parent" ? open : open.filter((s) => !s.blocked);
  const pool = ready.length ? ready : open;
  const next =
    kind === "parent"
      ? pool[0]
      : [...pool].sort((a, b) => (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") || a.step - b.step)[0];
  const dues = list.map((s) => s.dueDate).filter((d): d is string => !!d);
  const plan: RunningPlan = {
    key,
    kind,
    title,
    parentId: parent?.id ?? null,
    parentSeq: parent?.seq ?? null,
    dueDate: parent?.dueDate ?? (dues.length ? dues.sort().at(-1)! : null),
    total: list.length,
    done,
    next: next ?? null,
    after: null,
    steps,
    stuck: stuckSteps(steps),
    lastMovedAt: [...list, ...(parent ? [parent] : [])].reduce<string | null>((m, r) => (r.updatedAt && (!m || r.updatedAt > m) ? r.updatedAt : m), null),
  };
  plan.after = plan.next ? afterStep(plan, plan.next.id) : null;
  return plan;
}

const byDueThenStep = (a: PlanStep, b: PlanStep) => (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") || a.step - b.step;

/**
 * 段 id が済んだら、次にやる段(#878)。今日の3つの「済むと → 次」と、ホームの「その次」に使う。
 * - 親子: 作った順で、その段より後の、まだ済んでいない最初の段
 * - それ以外: その段の前提(さかのぼって全部)は、その段より先に済むので、済んだ物として見る。その上で、
 *   1. その段を前提に持ち、ほかの前提が全部済む段
 *   2. その段を前提に持つが、ほかの前提も待つ段(blocked のまま返す)
 *   3. 前提の済んだ、ほかの段
 *   の順に、締切が近い物(同じなら作った順)。次の段の選び方(build)と同じ並べ方にする
 */
export function afterStep(plan: Pick<RunningPlan, "kind" | "steps">, id: string): PlanStep | null {
  const x = plan.steps.find((s) => s.id === id);
  if (!x) return null;
  if (plan.kind === "parent") return plan.steps.find((s) => !isDone(s.status) && s.id !== id && s.step > x.step) ?? null;
  const byId = new Map(plan.steps.map((s) => [s.id, s]));
  // その段と、その段の前提(計画の中をさかのぼる)。どれも、その段が済む時には済んでいる
  const before = new Set<string>([id]);
  const stack = [...x.openPrereqs];
  while (stack.length) {
    const cur = stack.pop()!;
    if (before.has(cur)) continue;
    before.add(cur);
    stack.push(...(byId.get(cur)?.openPrereqs ?? []));
  }
  const open = plan.steps.filter((s) => !isDone(s.status) && !before.has(s.id));
  const waitsOnX = open.filter((s) => s.openPrereqs.includes(id));
  const freed = waitsOnX.filter((s) => s.openPrereqs.every((p) => before.has(p))).sort(byDueThenStep);
  const ready = open.filter((s) => s.openPrereqs.every((p) => before.has(p))).sort(byDueThenStep);
  return freed[0] ?? waitsOnX.sort(byDueThenStep)[0] ?? ready[0] ?? null;
}

/** 段 id の前提を、計画の中でさかのぼって全部(済んでいない物だけ) */
function prereqsOf(plan: Pick<RunningPlan, "steps">, id: string): Set<string> {
  const byId = new Map(plan.steps.map((s) => [s.id, s]));
  const out = new Set<string>();
  const stack = [...(byId.get(id)?.openPrereqs ?? [])];
  while (stack.length) {
    const cur = stack.pop()!;
    if (out.has(cur)) continue;
    out.add(cur);
    stack.push(...(byId.get(cur)?.openPrereqs ?? []));
  }
  return out;
}

/** 「済むと → 次」の1行に出す物(#878) */
export interface NextStep {
  id: string;
  seq: number | null;
  /** 段の題名(計画の頭の【名前】は外す) */
  title: string;
  /** 計画の名前 */
  plan: string;
  assigneeType: string | null;
  assigneeId: string | null;
  claimedBy: string | null;
  /** ほかにも済んでいない前提がある */
  blocked: boolean;
}

/** 段の題名から、計画の名前と同じ頭の【名前】を外す(同じ言葉が並ぶため) */
export const stepTitleOf = (plan: Pick<RunningPlan, "kind">, title: string) => (plan.kind === "label" ? title.replace(/^\s*【[^】]*】\s*/, "") : title);

/**
 * タスクごとに、済んだら次にやる段(#878)。走っている計画の段だけ。計画に入っていないタスクと、次の段が無い物は入らない
 */
export function unlocksFor(ids: string[], plans: RunningPlan[] = runningPlans()): Record<string, NextStep> {
  const want = new Set(ids);
  const out: Record<string, NextStep> = {};
  for (const p of plans) {
    for (const s of p.steps) {
      if (!want.has(s.id) || out[s.id]) continue;
      const a = afterStep(p, s.id);
      if (!a) continue;
      out[s.id] = {
        id: a.id,
        seq: a.seq,
        title: stepTitleOf(p, a.title),
        plan: p.title,
        assigneeType: a.assigneeType,
        assigneeId: a.assigneeId,
        claimedBy: a.claimedBy,
        // その段のほかにも、済んでいない前提を待つ(計画の外の前提を含む)
        blocked: a.openPrereqs.some((q) => q !== s.id && !prereqsOf(p, s.id).has(q)),
      };
    }
  }
  return out;
}

/** 計画の次の段のうち、自分が今すぐ始められる物(#878)。今日の3つの候補に「計画の次の段」として足す */
export function readyNextSteps(plans: RunningPlan[] = runningPlans()): string[] {
  return plans
    .map((p) => p.next)
    .filter((n): n is PlanStep => !!n && !n.blocked && n.assigneeType !== "ai" && (n.status === "todo" || n.status === "doing"))
    .map((n) => n.id);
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
        .where(and(inArray(tasks.id, parentIds), ne(settledStatus, "done"), ne(tasks.status, "archived")))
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

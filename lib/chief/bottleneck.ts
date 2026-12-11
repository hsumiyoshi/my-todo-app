/**
 * 秘書長の作る順の3(#1348)の、今の詰まり(ボトルネック)。計画ごとに1つ。
 *
 * - 候補はアプリが計算で出す(Claude API は使わない)。決める・外すのは人間だけ(1回押す)
 *   候補: ほかの段が前提で待っている、済んでいない段(自分の前提が済んだ物を先に、段の順)。無ければ、止まっている段の最初
 * - アプリが見るのは「解けたか」だけ。詰まりのタスクが済んだ・片付いた・消えたら resolved にし、次の候補を出す
 * - AI は読むだけ(get_briefing の1行・start_session の短い一覧)。書く口は人間だけ(app/api/chief/bottleneck)
 *
 * ここは計画(lib/plans.ts)とタスクだけを読む。つつく(lib/chief/nudge.ts)と画面の形(lib/chief/view.ts)が、ここを読む
 */
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { runningPlans, type PlanStep, type RunningPlan } from "../plans";
import { ValidationError } from "../tasks";

export type BottleneckStatus = "active" | "resolved" | "cleared";

export interface Bottleneck {
  id: number;
  planKey: string;
  planTitle: string;
  taskId: string;
  status: BottleneckStatus;
  setAt: string;
  endedAt: string | null;
  /** 人間がつつきに「違う」を押した時刻。その後は、つつかず、提案も出さない */
  quietAt: string | null;
}

type Row = { id: number; plan_key: string; plan_title: string; task_id: string; status: string; set_at: string; ended_at: string | null; quiet_at: string | null };
const toBottleneck = (r: Row): Bottleneck => ({
  id: r.id,
  planKey: r.plan_key,
  planTitle: r.plan_title,
  taskId: r.task_id,
  status: r.status as BottleneckStatus,
  setAt: r.set_at,
  endedAt: r.ended_at,
  quietAt: r.quiet_at,
});

export function getBottleneck(id: number): Bottleneck | null {
  const r = getDb().get<Row>(sql`SELECT * FROM chief_bottlenecks WHERE id = ${id}`);
  return r ? toBottleneck(r) : null;
}

/** 今の詰まり(active)の全部。決めた順 */
export function activeBottlenecks(): Bottleneck[] {
  return getDb().all<Row>(sql`SELECT * FROM chief_bottlenecks WHERE status = 'active' ORDER BY id`).map(toBottleneck);
}

/** そのタスクが、どれかの計画の今の詰まりなら、その詰まり */
export function bottleneckOfTask(taskId: string): Bottleneck | null {
  const r = getDb().get<Row>(sql`SELECT * FROM chief_bottlenecks WHERE status = 'active' AND task_id = ${taskId} ORDER BY id DESC LIMIT 1`);
  return r ? toBottleneck(r) : null;
}

/**
 * 計画の今の詰まりの候補。ほかの段が前提で待っている、済んでいない段を先に見る(自分の前提が済んだ物 → 段の順)。
 * 無ければ、止まっている段(あなたの番 → 他者待ち)の最初。exclude は外す段(解けた詰まり・今の詰まり)
 */
export function bottleneckCandidate(plan: Pick<RunningPlan, "steps" | "stuck">, exclude: string | null = null): PlanStep | null {
  const open = plan.steps.filter((s) => s.status !== "done" && s.status !== "archived" && s.id !== exclude);
  const dependedOn = open.filter((s) => open.some((o) => o.id !== s.id && o.openPrereqs.includes(s.id)));
  const free = dependedOn.filter((s) => s.openPrereqs.length === 0);
  const pick = free[0] ?? dependedOn[0];
  if (pick) return pick;
  return plan.stuck.find((s) => s.id !== exclude) ?? null;
}

/**
 * 詰まりのタスクが済んだ・片付いた・消えた物を、解けた(resolved)にする。アプリが見るのは、ここだけ。
 * 画面と AI の読む口、毎時の仕事が、読む前に呼ぶ。解けた数を返す
 */
export function resolveFinished(now = new Date()): number {
  const at = now.toISOString();
  const r = getDb().run(sql`UPDATE chief_bottlenecks SET status = 'resolved', ended_at = ${at}
    WHERE status = 'active' AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id = chief_bottlenecks.task_id AND t.status NOT IN ('done', 'archived'))`);
  return Number(r.changes ?? 0);
}

/** その計画の、いちばん新しく解けた詰まり(次の候補を「前の詰まりが解けました」と出すため) */
export function lastResolved(planKey: string): Bottleneck | null {
  const r = getDb().get<Row>(sql`SELECT * FROM chief_bottlenecks WHERE plan_key = ${planKey} AND status = 'resolved' ORDER BY ended_at DESC, id DESC LIMIT 1`);
  return r ? toBottleneck(r) : null;
}

/**
 * その計画の、今の詰まり(active)の行(決めた順)。計画のキーで探し、段のタスクでも探す。
 * 前提のつながりの計画は、いちばん古い段を片付けるとキーが変わる。キーだけで探すと、前のキーの詰まりを見落とす。
 * ふつうは0か1つ。キーが変わる前と後の2つがあれば、両方を返す(決め直す・外す時に、両方を外す)
 */
export function activeRowsOfPlan(plan: Pick<RunningPlan, "key" | "steps">): Bottleneck[] {
  const ids = plan.steps.map((s) => s.id);
  const byStep = ids.length
    ? sql` OR task_id IN (${sql.join(
        ids.map((id) => sql`${id}`),
        sql`, `
      )})`
    : sql``;
  return getDb()
    .all<Row>(sql`SELECT * FROM chief_bottlenecks WHERE status = 'active' AND (plan_key = ${plan.key}${byStep}) ORDER BY id`)
    .map(toBottleneck);
}

/** 計画をキーで探す。無ければ断る */
function planOf(planKey: unknown, plans: RunningPlan[]): RunningPlan {
  if (typeof planKey !== "string" || !planKey) throw new ValidationError("計画のキー(plan)を送ってください");
  const plan = plans.find((p) => p.key === planKey);
  if (!plan) throw new ValidationError("走っている計画に見つかりません。画面を読み直してください");
  return plan;
}

/**
 * 今の詰まりを決める(人間だけ。口で確かめる)。計画の済んでいない段だけを選べる。
 * 同じ計画に今の詰まりがあれば、替える(前の物は cleared)。キーが変わる前の詰まりも、段のタスクで見つけて外す(1つの計画に1つ)。
 * 同じタスクなら、外さずに返す(キーが変わっていれば、今のキーに直す)
 */
export function setBottleneck(planKey: unknown, taskId: unknown, now = new Date(), plans: RunningPlan[] = runningPlans()): Bottleneck {
  const plan = planOf(planKey, plans);
  if (typeof taskId !== "string" || !taskId) throw new ValidationError("詰まりにする段(task)を送ってください");
  const step = plan.steps.find((s) => s.id === taskId);
  if (!step) throw new ValidationError("その計画の段ではありません");
  if (step.status === "done" || step.status === "archived") throw new ValidationError("済んだ段は、詰まりにできません");
  const db = getDb();
  return db.transaction(() => {
    const at = now.toISOString();
    const rows = activeRowsOfPlan(plan);
    const same = rows.find((r) => r.taskId === taskId);
    for (const r of rows) if (r !== same) db.run(sql`UPDATE chief_bottlenecks SET status = 'cleared', ended_at = ${at} WHERE id = ${r.id}`);
    if (same) {
      if (same.planKey !== plan.key || same.planTitle !== plan.title) db.run(sql`UPDATE chief_bottlenecks SET plan_key = ${plan.key}, plan_title = ${plan.title} WHERE id = ${same.id}`);
      return getBottleneck(same.id)!;
    }
    const id = db.get<{ id: number }>(
      sql`INSERT INTO chief_bottlenecks (plan_key, plan_title, task_id, status, set_at) VALUES (${plan.key}, ${plan.title}, ${taskId}, 'active', ${at}) RETURNING id`
    )!.id;
    return getBottleneck(id)!;
  });
}

/**
 * 今の詰まりを外す(人間だけ)。無ければ断る。走っている計画なら、段のタスクでも探す(キーが変わる前の詰まりも外す)。
 * 計画が見つからない時(済んだ・片付いた)は、キーだけで探す
 */
export function clearBottleneck(planKey: unknown, now = new Date(), plans: RunningPlan[] = runningPlans()): Bottleneck {
  if (typeof planKey !== "string" || !planKey) throw new ValidationError("計画のキー(plan)を送ってください");
  const plan = plans.find((p) => p.key === planKey);
  const rows = plan
    ? activeRowsOfPlan(plan)
    : getDb().all<Row>(sql`SELECT * FROM chief_bottlenecks WHERE plan_key = ${planKey} AND status = 'active' ORDER BY id`).map(toBottleneck);
  if (!rows.length) throw new ValidationError("この計画には、今の詰まりがありません");
  const db = getDb();
  db.transaction(() => {
    for (const r of rows) db.run(sql`UPDATE chief_bottlenecks SET status = 'cleared', ended_at = ${now.toISOString()} WHERE id = ${r.id}`);
  });
  return getBottleneck(rows.at(-1)!.id)!;
}

/**
 * タスクが最後に動いた時刻。人間か AI の記録(コメント・状態・更新・質問)の、いちばん新しい物。
 * 秘書長(chief)・自動(system)・クローンの書き込みは数えない(つついた事を、動いた事にしない)。記録が無ければ作った時刻
 */
export function lastMovedAt(taskId: string): string | null {
  const db = getDb();
  const a = db.get<{ at: string | null }>(
    sql`SELECT MAX(created_at) AS at FROM activity_log WHERE task_id = ${taskId} AND (actor = 'human' OR actor LIKE 'ai:%')`
  )?.at;
  if (a) return a;
  return db.get<{ created_at: string }>(sql`SELECT created_at FROM tasks WHERE id = ${taskId}`)?.created_at ?? null;
}

/**
 * 詰まりを見始めた後で、最後に動いた時刻。決めた時刻より前の動きは、決めた時刻にそろえる
 * (決めてすぐに「10日動いていない」とつつかない)
 */
export function movedSince(b: Pick<Bottleneck, "taskId" | "setAt">): string {
  const moved = lastMovedAt(b.taskId);
  return moved && moved > b.setAt ? moved : b.setAt;
}

/**
 * 詰まりのタスクで、次に動くのは誰か。AI の質問に答える・AI の報告を選ぶのを待っている時は人間。
 * AI の担当でも、Inbox と Backlog の物は人間(AI へ出すのは人間。AI は Todo になるまで手を付けない)。ほかは担当(AI か人間)
 */
export function ownerOf(t: { status: string; assigneeType: string; reportedAt?: string | null }): "ai" | "human" {
  if (t.status === "waiting") return "human";
  if (t.status === "doing" && t.reportedAt) return "human";
  if (t.status === "inbox" || t.status === "backlog") return "human";
  return t.assigneeType === "ai" ? "ai" : "human";
}

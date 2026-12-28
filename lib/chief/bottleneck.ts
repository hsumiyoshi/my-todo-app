/**
 * 計画ごとの「今の詰まり」(#1348 → #1754)。計画ごとに1つ。
 *
 * - 選ぶのは秘書(アプリの計算。lib/chief/pick.ts)。止まっている段のうち、後ろでいちばん多く待たせている物に、訳を1行付ける。
 *   前は人間が決めるまで何も起きず、本番では1つも付かなかった。どれが詰まりか分かっていれば、人間はもう進めている(#1754)
 * - 人間は、違う時だけ「違う」を押す。言われた物は、もう選ばない。ほかの段を、人間が詰まりに決める事もできる(その段は、済むまで替えない)
 * - 詰まりのタスクが済んだ・片付いた・消えたら resolved、また動き出したら moved にする
 * - AI は読むだけ(get_briefing の1行・start_session の短い一覧)。書く口は人間だけ(app/api/chief/bottleneck)
 */
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { runningPlans, type RunningPlan } from "../plans";
import { ValidationError } from "../tasks";

export type BottleneckStatus = "active" | "resolved" | "moved" | "cleared" | "wrong";

export interface Bottleneck {
  id: number;
  planKey: string;
  planTitle: string;
  taskId: string;
  status: BottleneckStatus;
  setAt: string;
  endedAt: string | null;
  /** 選んだのは秘書(chief)か、人間(human)か */
  setBy: "chief" | "human";
  /** 秘書が選んだ訳の1行 */
  why: string | null;
}

type Row = { id: number; plan_key: string; plan_title: string; task_id: string; status: string; set_at: string; ended_at: string | null; set_by: string; why: string | null };
const toBottleneck = (r: Row): Bottleneck => ({
  id: r.id,
  planKey: r.plan_key,
  planTitle: r.plan_title,
  taskId: r.task_id,
  status: r.status as BottleneckStatus,
  setAt: r.set_at,
  endedAt: r.ended_at,
  setBy: r.set_by === "chief" ? "chief" : "human",
  why: r.why,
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
 * 詰まりのタスクが済んだ・片付いた・消えた物を、解けた(resolved)にする。アプリが見るのは、ここだけ。
 * 画面と AI の読む口、毎時の仕事が、読む前に呼ぶ。解けた数を返す
 */
export function resolveFinished(now = new Date()): number {
  const at = now.toISOString();
  const r = getDb().run(sql`UPDATE chief_bottlenecks SET status = 'resolved', ended_at = ${at}
    WHERE status = 'active' AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id = chief_bottlenecks.task_id AND t.status NOT IN ('done', 'archived'))`);
  return Number(r.changes ?? 0);
}

/** その計画の、いちばん新しく解けた詰まり(「前の詰まりが解けました」と出すため) */
export function lastResolved(planKey: string): Bottleneck | null {
  const r = getDb().get<Row>(sql`SELECT * FROM chief_bottlenecks WHERE plan_key = ${planKey} AND status = 'resolved' ORDER BY ended_at DESC, id DESC LIMIT 1`);
  return r ? toBottleneck(r) : null;
}

/**
 * その計画の、今の詰まり(active)の行(決めた順)。計画のキーで探し、段のタスクでも探す。
 * 前提のつながりの計画は、いちばん古い段を片付けるとキーが変わる。キーだけで探すと、前のキーの詰まりを見落とす。
 * ふつうは0か1つ。キーが変わる前と後の2つがあれば、両方を返す(決め直す・「違う」の時に、両方を終わりにする)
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
 * 人間が「違う」と言ったタスク。秘書は、もう詰まりに選ばず、朝の報告にも載せない(印の「違う」も、報告の「違う」も同じ)。
 * その後に人間が自分で詰まりに決めた物は、入れない(新しい言葉のほうを取る)
 */
export function saidWrong(): Set<string> {
  return new Set(
    getDb()
      .all<{ id: string }>(
        sql`SELECT w.task_id AS id FROM (
            SELECT task_id, MAX(at) AS at FROM (
              SELECT task_id, ended_at AS at FROM chief_bottlenecks WHERE status = 'wrong'
              UNION ALL SELECT task_id, outcome_at AS at FROM stall_items WHERE outcome = 'wrong'
            ) GROUP BY task_id
          ) w WHERE NOT EXISTS (SELECT 1 FROM chief_bottlenecks b WHERE b.task_id = w.task_id AND b.set_by = 'human' AND b.set_at > w.at)`
      )
      .map((r) => r.id)
  );
}

const endRow = (id: number, status: BottleneckStatus, at: string) => getDb().run(sql`UPDATE chief_bottlenecks SET status = ${status}, ended_at = ${at} WHERE id = ${id}`);

/** 今の詰まりを終わりにする(秘書が、また動き出した物を外す時) */
export const endBottleneck = (id: number, status: "moved", now = new Date()) => void endRow(id, status, now.toISOString());

/** 今の詰まりを1つ書く。呼ぶ前に、同じ計画の前の物を終わりにしておく */
export function addBottleneck(plan: Pick<RunningPlan, "key" | "title">, taskId: string, setBy: "chief" | "human", why: string | null, now = new Date()): Bottleneck {
  const id = getDb().get<{ id: number }>(
    sql`INSERT INTO chief_bottlenecks (plan_key, plan_title, task_id, status, set_at, set_by, why)
      VALUES (${plan.key}, ${plan.title}, ${taskId}, 'active', ${now.toISOString()}, ${setBy}, ${why}) RETURNING id`
  )!.id;
  return getBottleneck(id)!;
}

/** 続いている詰まりの、計画のキーと名前・訳を今の値に直す(前提のつながりの計画は、キーが変わる事がある) */
export function refreshBottleneck(b: Bottleneck, plan: Pick<RunningPlan, "key" | "title">, why: string | null): void {
  if (b.planKey === plan.key && b.planTitle === plan.title && b.why === why) return;
  getDb().run(sql`UPDATE chief_bottlenecks SET plan_key = ${plan.key}, plan_title = ${plan.title}, why = ${why} WHERE id = ${b.id}`);
}

/**
 * 今の詰まりを、人間が決める(口で確かめる)。計画の済んでいない段だけを選べる。
 * 同じ計画に今の詰まりがあれば、替える(前の物は cleared)。キーが変わる前の詰まりも、段のタスクで見つけて外す(1つの計画に1つ)
 */
export function setBottleneck(planKey: unknown, taskId: unknown, now = new Date(), plans: RunningPlan[] = runningPlans()): Bottleneck {
  const plan = planOf(planKey, plans);
  if (typeof taskId !== "string" || !taskId) throw new ValidationError("詰まりにするタスク(task)を送ってください");
  const step = plan.steps.find((s) => s.id === taskId);
  if (!step) throw new ValidationError("その計画のタスクではありません");
  if (step.status === "done" || step.status === "archived") throw new ValidationError("済んだタスクは、詰まりにできません");
  return getDb().transaction(() => {
    const rows = activeRowsOfPlan(plan);
    // 人間がもう決めてある段なら、そのまま(キーと名前だけ今の値に直す)
    const same = rows.find((r) => r.taskId === taskId && r.setBy === "human");
    for (const r of rows) if (r !== same) endRow(r.id, "cleared", now.toISOString());
    if (!same) return addBottleneck(plan, taskId, "human", null, now);
    refreshBottleneck(same, plan, null);
    return getBottleneck(same.id)!;
  });
}

/**
 * 今の詰まりに「違う」(人間だけ)。そのタスクを、秘書はもう選ばない(saidWrong)。人間が自分で決めた物を外す時も同じ。
 * 無ければ断る。走っている計画なら、段のタスクでも探す(キーが変わる前の詰まりも外す)
 */
export function clearBottleneck(planKey: unknown, now = new Date(), plans: RunningPlan[] = runningPlans()): Bottleneck {
  if (typeof planKey !== "string" || !planKey) throw new ValidationError("計画のキー(plan)を送ってください");
  const plan = plans.find((p) => p.key === planKey);
  const rows = plan
    ? activeRowsOfPlan(plan)
    : getDb().all<Row>(sql`SELECT * FROM chief_bottlenecks WHERE plan_key = ${planKey} AND status = 'active' ORDER BY id`).map(toBottleneck);
  if (!rows.length) throw new ValidationError("この計画には、今の詰まりがありません");
  getDb().transaction(() => {
    for (const r of rows) endRow(r.id, "wrong", now.toISOString());
  });
  return getBottleneck(rows.at(-1)!.id)!;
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

/**
 * 今の詰まり(#1348)を、ホームの計画の行に出す形。GET /api/plans が、計画ごとに chief を足して返す。
 * 人間も AI も読む(AI は詰まりを読める。決める・外すのは人間だけ)
 */
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { getTask } from "../tasks";
import type { RunningPlan } from "../plans";
import { activeBottlenecks, bottleneckCandidate, ownerOf, resolveFinished, type Bottleneck } from "./bottleneck";
import { humanNudgeLine, unansweredNudges } from "./nudge";

/** 解けた詰まりを「前の詰まりが解けました」と出す日数 */
export const RESOLVED_SHOWN_DAYS = 7;

export interface BottleneckView {
  id: number;
  taskId: string;
  seq: number | null;
  title: string;
  status: string;
  dueDate: string | null;
  assigneeType: string;
  assigneeId: string | null;
  claimedBy: string | null;
  /** 次に動くのは誰か(AI の質問・報告を待つ時は人間) */
  owner: "ai" | "human";
  setAt: string;
  /** 人間の番のつつきの1行(「止まって 3日・資料が無い」)。つついていない時は null */
  nudge: string | null;
  /** 最後に動いた後の、答えの無いつつきの数 */
  nudges: number;
  /** まだ答えていない、秘書長の提案の札(受付の窓にある)。無ければ null */
  proposalId: number | null;
  /** 人間がつつきに「違う」を押した(もうつつかない) */
  quiet: boolean;
}

export interface PlanChief {
  bottleneck: BottleneckView | null;
  /** 今の詰まりが無い時の、1回押して決める候補 */
  candidate: { id: string; seq: number | null; title: string } | null;
  /** 今の詰まりが無く、7日の内に解けた詰まりがある時、その詰まり */
  resolved: { seq: number | null; title: string } | null;
}

/** まだ答えていない、その詰まりへの秘書長の提案の札 */
export function pendingProposal(bottleneckId: number): number | null {
  const r = getDb().get<{ id: number }>(
    sql`SELECT id FROM chat_proposals WHERE kind = 'judgment' AND applied_at IS NULL AND json_valid(changes)
      AND json_extract(changes, '$.bottleneckId') = ${bottleneckId} ORDER BY id DESC LIMIT 1`
  );
  return r?.id ?? null;
}

export function bottleneckView(b: Bottleneck, now = new Date()): BottleneckView | null {
  const t = getTask(b.taskId);
  if (!t) return null;
  return {
    id: b.id,
    taskId: t.id,
    seq: t.seq,
    title: t.title,
    status: t.status,
    dueDate: t.dueDate,
    assigneeType: t.assigneeType,
    assigneeId: t.assigneeId,
    claimedBy: t.claimedBy,
    owner: ownerOf(t),
    setAt: b.setAt,
    nudge: humanNudgeLine(b, t, now),
    nudges: unansweredNudges(b).length,
    proposalId: pendingProposal(b.id),
    quiet: !!b.quietAt,
  };
}

type Last = { plan_key: string; task_id: string; status: string; ended_at: string | null };

/**
 * 計画ごとの今の詰まり・候補・解けた詰まり。解けた詰まりを先に閉じる。
 * 詰まりは計画のキーで探し、無ければ段のタスクで探す(前提のつながりの計画は、キーが変わる事があるため)。
 * 人間が外した(cleared)計画には、候補を出さない(段の一覧の「詰まりにする」で、また決められる)
 */
export function plansWithChief<T extends RunningPlan>(plans: T[], now = new Date()): (T & { chief: PlanChief })[] {
  resolveFinished(now);
  const active = activeBottlenecks();
  const rows = getDb().all<Last>(sql`SELECT plan_key, task_id, status, ended_at FROM chief_bottlenecks ORDER BY id`);
  // その計画の、いちばん新しい詰まり。キーで探し、段のタスクでも探す(前提のつながりの計画は、キーが変わる事がある)
  const lastOf = (p: T) => rows.filter((r) => r.plan_key === p.key || p.steps.some((s) => s.id === r.task_id)).at(-1);
  const since = new Date(now.getTime() - RESOLVED_SHOWN_DAYS * 86_400_000).toISOString();
  return plans.map((p) => {
    const b = active.find((x) => x.planKey === p.key) ?? active.find((x) => p.steps.some((s) => s.id === x.taskId));
    if (b) return { ...p, chief: { bottleneck: bottleneckView(b, now), candidate: null, resolved: null } };
    const last = lastOf(p);
    if (last?.status === "cleared") return { ...p, chief: { bottleneck: null, candidate: null, resolved: null } };
    const solved = last?.status === "resolved" && (last.ended_at ?? "") >= since ? getTask(last.task_id) : null;
    const c = bottleneckCandidate(p, last?.task_id ?? null);
    return {
      ...p,
      chief: {
        bottleneck: null,
        candidate: c ? { id: c.id, seq: c.seq, title: c.title } : null,
        resolved: solved ? { seq: solved.seq, title: solved.title } : null,
      },
    };
  });
}

/** start_session に載せる数の上限(読む量を増やしすぎない) */
export const AI_BOTTLENECKS_MAX = 5;

/**
 * AI の start_session に載せる、自分の担当の今の詰まり(#1348)。名指しが自分(作業用の子は受付の親)か、名指しの無い物。
 * asked は、秘書長がつついて答えを待っている回数(返事は add_comment。秘書長のコメントは人間の指示ではない)
 */
export function bottlenecksForAi(actor: string, familyRoot: (a: string) => string): { seq: number | null; title: string; plan: string; asked?: number }[] {
  resolveFinished();
  const me = familyRoot(actor);
  const out: { seq: number | null; title: string; plan: string; asked?: number }[] = [];
  for (const b of activeBottlenecks()) {
    const t = getTask(b.taskId);
    if (!t || t.assigneeType !== "ai") continue;
    if (t.assigneeId && familyRoot(`ai:${t.assigneeId}`) !== me) continue;
    const asked = unansweredNudges(b).filter((n) => n.owner === "ai").length;
    out.push({ seq: t.seq, title: t.title, plan: b.planTitle, ...(asked ? { asked } : {}) });
    if (out.length >= AI_BOTTLENECKS_MAX) break;
  }
  return out;
}

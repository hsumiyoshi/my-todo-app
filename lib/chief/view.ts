/**
 * 今の詰まり(#1348 → #1754)を、ホームの計画の行に出す形。GET /api/plans が、計画ごとに chief を足して返す。
 * 人間も AI も読む(秘書が選び、人間が「違う」を押す。AI は読むだけ)
 */
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { getTask } from "../tasks";
import type { RunningPlan } from "../plans";
import { activeBottlenecks, ownerOf, resolveFinished, type Bottleneck } from "./bottleneck";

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
  setBy: "chief" | "human";
  /** 秘書が選んだ訳の1行(「後ろで8件が待つ・6日 進んでいない」)。人間が決めた物は null */
  why: string | null;
}

export interface PlanChief {
  bottleneck: BottleneckView | null;
  /** 今の詰まりが無く、7日の内に解けた詰まりがある時、その詰まり */
  resolved: { seq: number | null; title: string } | null;
}

export function bottleneckView(b: Bottleneck): BottleneckView | null {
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
    setBy: b.setBy,
    why: b.why,
  };
}

type Last = { plan_key: string; task_id: string; status: string; ended_at: string | null };

/**
 * 計画ごとの今の詰まりと、解けた詰まり。解けた詰まりを先に閉じる。
 * 詰まりは計画のキーで探し、無ければ段のタスクで探す(前提のつながりの計画は、キーが変わる事があるため)
 */
export function plansWithChief<T extends RunningPlan>(plans: T[], now = new Date()): (T & { chief: PlanChief })[] {
  resolveFinished(now);
  const active = activeBottlenecks();
  const rows = getDb().all<Last>(sql`SELECT plan_key, task_id, status, ended_at FROM chief_bottlenecks ORDER BY id`);
  // その計画の、いちばん新しい詰まり。キーで探し、段のタスクでも探す
  const lastOf = (p: T) => rows.filter((r) => r.plan_key === p.key || p.steps.some((s) => s.id === r.task_id)).at(-1);
  const since = new Date(now.getTime() - RESOLVED_SHOWN_DAYS * 86_400_000).toISOString();
  return plans.map((p) => {
    const b = active.find((x) => x.planKey === p.key) ?? active.find((x) => p.steps.some((s) => s.id === x.taskId));
    if (b) return { ...p, chief: { bottleneck: bottleneckView(b), resolved: null } };
    const last = lastOf(p);
    const solved = last?.status === "resolved" && (last.ended_at ?? "") >= since ? getTask(last.task_id) : null;
    return { ...p, chief: { bottleneck: null, resolved: solved ? { seq: solved.seq, title: solved.title } : null } };
  });
}

/** start_session に載せる数の上限(読む量を増やしすぎない) */
export const AI_BOTTLENECKS_MAX = 5;

/** AI の start_session に載せる、自分の担当の今の詰まり。名指しが自分(作業用の子は受付の親)か、名指しの無い物 */
export function bottlenecksForAi(actor: string, familyRoot: (a: string) => string): { seq: number | null; title: string; plan: string; why?: string }[] {
  resolveFinished();
  const me = familyRoot(actor);
  const out: { seq: number | null; title: string; plan: string; why?: string }[] = [];
  for (const b of activeBottlenecks()) {
    const t = getTask(b.taskId);
    if (!t || t.assigneeType !== "ai") continue;
    if (t.assigneeId && familyRoot(`ai:${t.assigneeId}`) !== me) continue;
    out.push({ seq: t.seq, title: t.title, plan: b.planTitle, ...(b.why ? { why: b.why } : {}) });
    if (out.length >= AI_BOTTLENECKS_MAX) break;
  }
  return out;
}

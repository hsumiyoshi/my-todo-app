import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { getFrameSettings } from "../frames";
import { createTask, updateTask, ValidationError } from "../tasks";
import { goalWeekOf, movePatch, PICKS, type DayPlan, type Goal, type Move, type ThreePick } from "../todayThree";

/**
 * 今日の3つ(#730)の読み書き。1日の記録(決めた3つ・夜の書き出し)と、今週・今年の目標。
 * 人間の画面だけが使う(app/api/three。AI の鍵では断る)。夜の気分は、記録庫の気分(#497)に残す
 */

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
/** 夜の書き出しは、1日に20行まで・1行100字まで */
export const DUMP_MAX = 20;
export const DUMP_LEN = 100;
/** 目標の1行の長さ */
export const GOAL_LEN = 100;
const TITLE_LEN = 200;

const day = (v: unknown, name = "date"): string => {
  if (typeof v !== "string" || !DAY_RE.test(v) || Number.isNaN(new Date(`${v}T00:00:00`).getTime())) {
    throw new ValidationError(`${name} は YYYY-MM-DD で送ってください`);
  }
  return v;
};
const oneLine = (v: string) => v.replace(/\s*\n\s*/g, " ").trim();
const parseJson = <T>(raw: string | null, fallback: T): T => {
  try {
    const v = JSON.parse(raw ?? "");
    return (Array.isArray(fallback) ? (Array.isArray(v) ? v : fallback) : v) as T;
  } catch {
    return fallback;
  }
};

type PlanRow = { date: string; picks: string; decided_at: string | null; closed_at: string | null; dumps: string };
const toPlan = (r: PlanRow): DayPlan => ({
  date: r.date,
  picks: parseJson<ThreePick[]>(r.picks, []),
  decidedAt: r.decided_at,
  closedAt: r.closed_at,
  dumps: parseJson<string[]>(r.dumps, []),
});

export function getDayPlan(date: string): DayPlan | null {
  const r = getDb().get<PlanRow>(sql`SELECT date, picks, decided_at, closed_at, dumps FROM day_plans WHERE date = ${date}`);
  return r ? toPlan(r) : null;
}

/** from 〜 to(両端を含む)の記録。古い順 */
export function dayPlans(from: string, to: string): DayPlan[] {
  return getDb()
    .all<PlanRow>(sql`SELECT date, picks, decided_at, closed_at, dumps FROM day_plans WHERE date >= ${from} AND date <= ${to} ORDER BY date`)
    .map(toPlan);
}

function upsert(date: string, fields: { picks?: ThreePick[]; decidedAt?: string | null; closedAt?: string | null; dumps?: string[] }, now: Date) {
  const before = getDayPlan(date);
  const picks = JSON.stringify(fields.picks ?? before?.picks ?? []);
  const decided = fields.decidedAt !== undefined ? fields.decidedAt : (before?.decidedAt ?? null);
  const closed = fields.closedAt !== undefined ? fields.closedAt : (before?.closedAt ?? null);
  const dumps = JSON.stringify(fields.dumps ?? before?.dumps ?? []);
  getDb().run(sql`INSERT INTO day_plans (date, picks, decided_at, closed_at, dumps, updated_at)
    VALUES (${date}, ${picks}, ${decided}, ${closed}, ${dumps}, ${now.toISOString()})
    ON CONFLICT(date) DO UPDATE SET picks = excluded.picks, decided_at = excluded.decided_at, closed_at = excluded.closed_at,
      dumps = excluded.dumps, updated_at = excluded.updated_at`);
}

/** 画面から届いた3つを確かめる。1〜3件。同じタスクを2回入れない */
export function cleanPicks(raw: unknown): ThreePick[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > PICKS) throw new ValidationError(`3つは1〜${PICKS}件で送ってください`);
  const seen = new Set<string>();
  return raw.map((p): ThreePick => {
    const o = (p ?? {}) as Record<string, unknown>;
    const taskId = typeof o.taskId === "string" && o.taskId ? o.taskId : null;
    const title = typeof o.title === "string" ? oneLine(o.title).slice(0, TITLE_LEN) : "";
    if (!title) throw new ValidationError("題名の無い物は選べません");
    if (taskId) {
      if (seen.has(taskId)) throw new ValidationError("同じタスクを2回選んでいます");
      seen.add(taskId);
    }
    return {
      taskId,
      title,
      reason: typeof o.reason === "string" ? o.reason.slice(0, 40) : "",
      category: typeof o.category === "string" && o.category ? o.category.slice(0, 32) : null,
      goal: o.goal === true,
    };
  });
}

/**
 * 「これでいく」。3つを決める。夜に書き出した行(タスクの無い物)を選んだ時は、その日の予定のタスクにする。
 * 決め直す時も同じ口を使う(決めた時刻は最初の物を残す)
 */
export function decideDay(dateIn: unknown, picksIn: unknown, now = new Date()): DayPlan {
  const date = day(dateIn);
  const picks = cleanPicks(picksIn).map((p) =>
    p.taskId ? p : { ...p, taskId: createTask({ title: p.title, status: "todo", scheduledDate: date }, "human").id }
  );
  const before = getDayPlan(date);
  upsert(date, { picks, decidedAt: before?.decidedAt ?? now.toISOString() }, now);
  return getDayPlan(date)!;
}

/** 「決め直す」。3つは残したまま、決める前の形に戻す(案を選び直せるように) */
export function undecideDay(dateIn: unknown, now = new Date()): DayPlan | null {
  const date = day(dateIn);
  if (!getDayPlan(date)) return null;
  upsert(date, { decidedAt: null }, now);
  return getDayPlan(date);
}

/** 夜の書き出しを確かめる。空の行は捨て、1行にまとめる */
export function cleanDumps(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new ValidationError("書き出しは文字の並びで送ってください");
  const lines = raw.map((x) => (typeof x === "string" ? oneLine(x) : "")).filter(Boolean);
  if (lines.length > DUMP_MAX) throw new ValidationError(`書き出しは${DUMP_MAX}行までです`);
  if (lines.some((l) => l.length > DUMP_LEN)) throw new ValidationError(`書き出しの1行は${DUMP_LEN}字までです`);
  return lines;
}

const MOVES: Move[] = ["tomorrow", "week", "drop"];

/**
 * 「今日をしめる」。残った物の行き先を変え、書き出しを残す。行き先を変えられるのは、その日の3つのタスクだけ。
 * 書き出しは次の朝の案に入る。しめ直してもよい(最後の書き出しが残る)
 */
export function closeDay(dateIn: unknown, input: { dumps?: unknown; moves?: unknown }, now = new Date()): DayPlan {
  const date = day(dateIn);
  const plan = getDayPlan(date);
  const mine = new Set((plan?.picks ?? []).map((p) => p.taskId).filter((x): x is string => !!x));
  const moves = input.moves === undefined || input.moves === null ? [] : input.moves;
  if (!Array.isArray(moves)) throw new ValidationError("行き先は並びで送ってください");
  const clean = moves.map((m) => {
    const o = (m ?? {}) as Record<string, unknown>;
    if (typeof o.taskId !== "string" || !mine.has(o.taskId)) throw new ValidationError("行き先を変えられるのは、その日の3つだけです");
    if (!MOVES.includes(o.to as Move)) throw new ValidationError("行き先は tomorrow・week・drop のどれかです");
    return { taskId: o.taskId, to: o.to as Move };
  });
  const dumps = cleanDumps(input.dumps);
  for (const m of clean) {
    const p = movePatch(m.to, date);
    // 予定日を外す時は空の文で送る(更新の口の決まり)
    updateTask(m.taskId, { ...(p.status ? { status: p.status } : {}), scheduledDate: p.scheduledDate ?? "" }, "human");
  }
  upsert(date, { closedAt: now.toISOString(), dumps }, now);
  return getDayPlan(date)!;
}

type GoalRow = { kind: string; period: string; category: string; text: string; task_id: string | null; plan: string | null };
const toGoal = (r: GoalRow): Goal => ({ kind: r.kind as Goal["kind"], period: r.period, category: r.category, text: r.text, taskId: r.task_id, plan: r.plan });

export function listGoals(kind: Goal["kind"], period: string): Goal[] {
  const order = new Map(getFrameSettings().categories.map((c, i) => [c.id, i]));
  return getDb()
    .all<GoalRow>(sql`SELECT kind, period, category, text, task_id, plan FROM goals WHERE kind = ${kind} AND period = ${period}`)
    .map(toGoal)
    .sort((a, b) => (order.get(a.category) ?? 99) - (order.get(b.category) ?? 99));
}

/**
 * 目標を書く。テーマごとに1つで、書き直すと置き換わる。空の文で消す。
 * 週は日曜の日付(#1164)、年は "2026" の形。テーマはテーマの枠の設定にある物だけ
 */
export function setGoal(input: Record<string, unknown>, now = new Date()): Goal | null {
  const kind = input.kind;
  if (kind !== "week" && kind !== "year") throw new ValidationError("kind は week か year です");
  const period = input.period;
  if (kind === "week" && (typeof period !== "string" || !DAY_RE.test(period) || goalWeekOf(period) !== period)) {
    throw new ValidationError("今週の目標の period は、その週の日曜の日付です");
  }
  if (kind === "year" && (typeof period !== "string" || !/^\d{4}$/.test(period))) throw new ValidationError("今年の目標の period は 2026 の形です");
  const category = input.category;
  if (typeof category !== "string" || !getFrameSettings().categories.some((c) => c.id === category)) {
    throw new ValidationError("テーマが見つかりません(テーマの枠の設定にあるテーマを選んでください)");
  }
  const text = typeof input.text === "string" ? oneLine(input.text) : "";
  const db = getDb();
  if (!text) {
    db.run(sql`DELETE FROM goals WHERE kind = ${kind} AND period = ${period as string} AND category = ${category}`);
    return null;
  }
  if (text.length > GOAL_LEN) throw new ValidationError(`目標は${GOAL_LEN}字までです`);
  const taskId = typeof input.taskId === "string" && input.taskId ? input.taskId : null;
  const plan = typeof input.plan === "string" && input.plan.trim() ? input.plan.trim().slice(0, 100) : null;
  db.run(sql`INSERT INTO goals (kind, period, category, text, task_id, plan, updated_at)
    VALUES (${kind}, ${period as string}, ${category}, ${text}, ${taskId}, ${plan}, ${now.toISOString()})
    ON CONFLICT(kind, period, category) DO UPDATE SET text = excluded.text, task_id = excluded.task_id, plan = excluded.plan,
      updated_at = excluded.updated_at`);
  return { kind, period: period as string, category, text, taskId, plan };
}

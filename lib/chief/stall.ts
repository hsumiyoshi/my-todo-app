/**
 * 止まっているタスクを見つける(#1754)。Claude API は使わず、データベースの記録だけから計算する。
 *
 * - 見る物: 開いているタスク。計画に入っていない物も見る
 * - 見ない物: 予定日が先・いつか(Backlog)・Inbox・個人の持ち場・趣味・繰り返し・他者待ち・「あとで」・本人だけの質問がある物・
 *   人間が「違う」と言った物
 * - 止まっている印(lib/chief/stallRules.ts): 予定日か締切を過ぎた・後ろで2つ以上が待ち2日動いていない・予定日を3回以上動かした
 * - 動いたかは、中身が進んだかで見る。予定日を動かした事と、人間の番の間に AI が材料を足した事は数えない。
 *   前は、どちらも「動いた」に数え、13回延ばした物が「1日」と出ていた
 * - 次に動く人で分ける。人間の物だけを聞き、AI だけで進む物と、前の段を待つ物は数だけ出す
 */
import { and, inArray, isNull, notInArray, or, sql } from "drizzle-orm";
import { getDb } from "../db";
import { tasks } from "../schema";
import { toApi, type Task } from "../tasks";
import { openPrerequisiteMap, waitingCountMap } from "../deps";
import { asideItems } from "../aside";
import { isWaitingOn } from "../place";
import { runningPlans, type RunningPlan } from "../plans";
import { ownerOf, saidWrong } from "./bottleneck";
import { STALL_MOVES_DAYS, stallFactLine, stallScore, stallSignals, type StallFacts, type StallSignal } from "./stallRules";

/** 秘書が手を出さない持ち場。趣味はつつかない(#1339)。個人の持ち場は、見本の時から外している */
export const STALL_SKIP_PROJECTS = ["hobby", "private"];
const HOBBY_PROJECT = "hobby";

const DAY_MS = 86_400_000;

/** 「更新」のうち、中身が進んだ事に数えない欄(日付・並び・仕分けだけの欄) */
const FILING_KEYS = new Set([
  "title", "scheduledDate", "dueDate", "timeBlockStart", "timeBlockEnd", "priority", "tags", "project", "parentId", "context",
  "assigneeType", "assigneeId", "estimateMin", "sortOrder", "recur", "waitingFor", "claimedBy", "claimedAt", "purpose",
]);

export interface Progress {
  /** 中身が最後に進んだ時刻。記録が無ければ作った時刻 */
  at: string;
  /** この30日に予定日を動かした回数(作った日に付けた分は数えない) */
  moves: number;
  movedSince: boolean;
  /** 中身が進んだ後に、AI が足した材料(コメント)の数。人間の番の物だけ */
  materials: number;
}

type Log = { task_id: string; actor: string; action: string; detail: string | null; created_at: string };
const localDay = (d: Date) => d.toLocaleDateString("sv-SE");
const ids = (list: string[]) => sql.join(list.map((id) => sql`${id}`), sql`, `);

const parse = (raw: string | null): Record<string, unknown> => {
  try {
    const v = JSON.parse(raw ?? "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
};

/** その記録が、中身を進めたか。owner は今の番(人間の番の間の AI のコメントは、材料を足しただけと見る) */
function moved(log: Log, d: Record<string, unknown>, owner: "ai" | "human"): boolean {
  const ai = log.actor.startsWith("ai:");
  if (log.actor !== "human" && !ai) return false;
  // 自分用の覚え書き(#1792)も、人間が手を動かした印に数える
  if (log.action === "memo") return !ai;
  if (log.action === "comment") return d.kind !== "note" && d.kind !== "read" && (!ai || owner === "ai" || d.kind === "report");
  if (log.action === "update") return (!ai || owner === "ai") && Object.keys(d).some((k) => !FILING_KEYS.has(k));
  if (log.action === "status_change") return d.to !== "backlog" && d.to !== "inbox";
  return log.action === "claim" || log.action === "review";
}

/** タスクごとの、中身の進み具合 */
export function progressOf(list: Pick<Task, "id" | "createdAt" | "status" | "assigneeType" | "reportedAt">[], now = new Date()): Map<string, Progress> {
  const out = new Map<string, Progress>();
  if (!list.length) return out;
  const db = getDb();
  const wanted = ids(list.map((t) => t.id));
  const logs = new Map<string, Log[]>();
  for (const l of db.all<Log>(sql`SELECT task_id, actor, action, detail, created_at FROM activity_log WHERE task_id IN (${wanted}) ORDER BY created_at, id`)) {
    logs.set(l.task_id, [...(logs.get(l.task_id) ?? []), l]);
  }
  // AI の質問も進みに数える(人間の番に替わった時刻から数え直す)
  const asked = new Map(
    db
      .all<{ task_id: string; at: string }>(sql`SELECT task_id, MAX(created_at) AS at FROM questions WHERE task_id IN (${wanted}) GROUP BY task_id`)
      .map((r) => [r.task_id, r.at])
  );
  const since = new Date(now.getTime() - STALL_MOVES_DAYS * DAY_MS).toISOString();
  for (const t of list) {
    const owner = ownerOf(t);
    const born = localDay(new Date(t.createdAt));
    let at = asked.get(t.id) ?? t.createdAt;
    let moves = 0;
    let lastMove = "";
    const said: string[] = [];
    for (const l of logs.get(t.id) ?? []) {
      const d = parse(l.detail);
      if (l.action === "update" && typeof d.scheduledDate === "string" && l.created_at >= since && localDay(new Date(l.created_at)) !== born) {
        moves++;
        lastMove = l.created_at;
      }
      if (moved(l, d, owner)) at = l.created_at > at ? l.created_at : at;
      else if (l.action === "comment" && l.actor.startsWith("ai:") && d.kind !== "note" && d.kind !== "read") said.push(l.created_at);
    }
    out.set(t.id, { at, moves, movedSince: lastMove > at, materials: said.filter((x) => x > at).length });
  }
  return out;
}

export interface Stalled {
  task: Task;
  facts: StallFacts;
  signals: StallSignal[];
  score: number;
  /** 数えて分かる訳の1行 */
  line: string;
  /** 次に動く人。waiting は、前の段か子のタスクを待つ物 */
  turn: "human" | "ai" | "waiting";
  progress: Progress;
  plan: RunningPlan | null;
}

/** 本人だけ(#1336)の、答えていない質問があるタスク。本人が決める事なので、秘書は手を出さない */
export function humanOnlyAsked(list: string[]): Set<string> {
  if (!list.length) return new Set();
  return new Set(
    getDb()
      .all<{ id: string }>(sql`SELECT DISTINCT task_id AS id FROM questions WHERE answered_at IS NULL AND human_only = 1 AND task_id IN (${ids(list)})`)
      .map((r) => r.id)
  );
}

/** 趣味の計画(#1339)の段。趣味の段が1つでもある計画は、全部の段に手を出さない */
function hobbySteps(plans: RunningPlan[]): Set<string> {
  const all = [...new Set(plans.flatMap((p) => [...p.steps.map((s) => s.id), ...(p.parentId ? [p.parentId] : [])]))];
  if (!all.length) return new Set();
  const hobby = new Set(getDb().all<{ id: string }>(sql`SELECT id FROM tasks WHERE project = ${HOBBY_PROJECT} AND id IN (${ids(all)})`).map((r) => r.id));
  const out = new Set<string>();
  for (const p of plans) {
    const steps = [...p.steps.map((s) => s.id), ...(p.parentId ? [p.parentId] : [])];
    if (steps.some((id) => hobby.has(id))) for (const id of steps) out.add(id);
  }
  return out;
}

/** 止まっているタスクの全部。聞く順の点が高い順 */
export function stalledTasks(now = new Date(), plans: RunningPlan[] = runningPlans()): Stalled[] {
  const today = localDay(now);
  const db = getDb();
  const open = db
    .select()
    .from(tasks)
    .where(
      and(
        inArray(tasks.status, ["todo", "doing", "waiting"]),
        isNull(tasks.recur),
        isNull(tasks.recurFrom),
        or(isNull(tasks.project), notInArray(tasks.project, STALL_SKIP_PROJECTS)),
        or(isNull(tasks.scheduledDate), sql`${tasks.scheduledDate} <= ${today}`)
      )
    )
    .all()
    .map(toApi)
    // 完了した後のやり取りの途中(#1816)は、作業は済んでいる
    .filter((t) => !isWaitingOn(t) && !t.talk);
  if (!open.length) return [];
  const list = open.map((t) => t.id);
  const progress = progressOf(open, now);
  const behind = waitingCountMap();
  const skip = new Set<string>([...asideItems(list, now.getTime()).keys(), ...humanOnlyAsked(list), ...saidWrong(), ...hobbySteps(plans)]);
  const blocked = new Set<string>(openPrerequisiteMap().keys());
  // 開いている子のタスク(下調べ・分けた段)がある物は、子が先に動く
  for (const r of db.all<{ id: string }>(sql`SELECT DISTINCT parent_id AS id FROM tasks WHERE parent_id IN (${ids(list)}) AND status NOT IN ('done', 'archived') AND talk IS NULL`)) blocked.add(r.id);
  const out: Stalled[] = [];
  for (const task of open) {
    if (skip.has(task.id)) continue;
    const p = progress.get(task.id)!;
    const facts: StallFacts = {
      dueDate: task.dueDate,
      scheduledDate: task.scheduledDate,
      behind: behind.get(task.id) ?? 0,
      idleDays: Math.max(0, Math.floor((now.getTime() - Date.parse(p.at)) / DAY_MS)),
      moves: p.moves,
      movedSince: p.movedSince,
    };
    const signals = stallSignals(facts, today);
    if (!signals.length) continue;
    out.push({
      task,
      facts,
      signals,
      score: stallScore(facts, today),
      line: stallFactLine(facts, today),
      turn: blocked.has(task.id) ? "waiting" : ownerOf(task),
      progress: p,
      plan: plans.find((x) => x.steps.some((s) => s.id === task.id)) ?? null,
    });
  }
  return out.sort((a, b) => b.score - a.score || (a.task.seq ?? 0) - (b.task.seq ?? 0));
}

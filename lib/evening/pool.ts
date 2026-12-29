/**
 * 今夜の順番(#1759)の候補を集める。Claude API は使わず、データベースの記録だけから選ぶ。
 *
 * - 入れる物: 次に動くのが人間の、開いているタスク。AI の担当でも、AI の質問・報告を人間が受け取る番の物は入れる
 *   (人間の手が要る続きが、AI の担当のまま残っている事が多い。1か月の下書きは、担当だけを見て落としていた)
 * - 入れない物: 予定日が先・いつか(Backlog)・Inbox・他者待ち・「あとで」・AI の返事待ち・開いている子がある物・趣味
 * - 前提が済んでいない物は、候補でなく、待っている物(blocked)として返す
 */
import { and, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { getDb } from "../db";
import { tasks } from "../schema";
import { awaitingAiReply, toApi, type Task } from "../tasks";
import { openPrerequisiteMap, waitingCountMap } from "../deps";
import { asideItems } from "../aside";
import { isWaitingOn } from "../place";
import { ownerOf } from "../chief/bottleneck";
import { isAutoMark } from "../dailyMarkRules";
import { isTodayOn, todayKey, todayNoOf } from "../todayMarkRules";
import { planAddDays } from "../monthPlan";
import { EVENING_CANDIDATES } from "./rules";

const HOBBY_PROJECT = "hobby";
const INACTIVE = ["done", "archived"];

export interface PoolTask {
  task: Task;
  score: number;
  /** AI の質問・報告を、人間が受け取る番 */
  waits: "question" | "report" | null;
  /** 後ろで待つ、開いているタスクの数 */
  behind: number;
  /** 今日やる(#1477)の旗を、人間が付けた */
  today: boolean;
  /** 毎日の物(#1783)。アプリが自動で旗を立てた。読むだけの物が多いので、手を動かす物の下に置く */
  daily: boolean;
}

export const waitsOf = (t: Pick<Task, "status" | "reportedAt">): "question" | "report" | null =>
  t.status === "waiting" ? "question" : t.status === "doing" && t.reportedAt ? "report" : null;

/** 人間の番の物か(AI の返事待ちは除く)。replying は awaitingAiReply の答え */
export const humanTurn = (t: Task, replying: Set<string>): boolean => !INACTIVE.includes(t.status) && !(t.talk && t.status === "todo") && ownerOf(t) === "human" && !replying.has(t.id);

/** 並べる目安の点。秘書の回が動かせない夜は、この順に出す */
function scoreOf(p: Omit<PoolTask, "score">, today: string): number {
  if (p.daily) return 0;
  const t = p.task;
  const by = (d: string | null, days: number) => !!d && d <= planAddDays(today, days);
  let n = 0;
  if (p.today) n += 100;
  n += by(t.dueDate, 0) ? 60 : by(t.dueDate, 1) ? 50 : by(t.dueDate, 3) ? 30 : by(t.dueDate, 7) ? 15 : 0;
  if (by(t.scheduledDate, 0)) n += 20;
  n += t.priority === 0 ? 40 : t.priority === 1 ? 25 : t.priority === 2 ? 5 : 0;
  n += Math.min(p.behind, 5) * 5;
  if (t.status === "doing" && !p.waits) n += 10;
  return n;
}

export interface EveningPool {
  /** 今夜できる物(点の高い順) */
  ready: PoolTask[];
  /** 前提が済めば始められる、人間の番の物と、済んでいない前提の番号 */
  blocked: { task: Task; after: number[] }[];
}

export function eveningPool(now = new Date()): EveningPool {
  const today = now.toLocaleDateString("sv-SE");
  const key = todayKey(now);
  const db = getDb();
  const open = db
    .select()
    .from(tasks)
    .where(
      and(
        inArray(tasks.status, ["todo", "doing", "waiting"]),
        or(isNull(tasks.project), ne(tasks.project, HOBBY_PROJECT)),
        or(isNull(tasks.scheduledDate), sql`${tasks.scheduledDate} <= ${today}`)
      )
    )
    .all()
    .map(toApi)
    .filter((t) => !isWaitingOn(t));
  if (!open.length) return { ready: [], blocked: [] };
  const replying = awaitingAiReply();
  const mine = open.filter((t) => humanTurn(t, replying));
  const ids = mine.map((t) => t.id);
  const aside = asideItems(ids, now.getTime());
  const pre = openPrerequisiteMap();
  const behind = waitingCountMap();
  const parents = new Set(
    ids.length
      ? db
          .select({ id: tasks.parentId })
          .from(tasks)
          .where(and(inArray(tasks.parentId, ids), sql`${tasks.status} NOT IN ('done', 'archived') AND ${tasks.talk} IS NULL`))
          .all()
          .map((r) => r.id)
      : []
  );
  const ready: PoolTask[] = [];
  const blocked: EveningPool["blocked"] = [];
  for (const task of mine) {
    if (aside.has(task.id)) continue;
    const waits = waitsOf(task);
    // 前提や子が残っていても、AI の質問・報告には答えられる
    if (!waits && pre.has(task.id)) {
      blocked.push({ task, after: pre.get(task.id)! });
      continue;
    }
    if (!waits && parents.has(task.id)) continue;
    const p = { task, waits, behind: behind.get(task.id) ?? 0, today: isTodayOn(task, key) && !isAutoMark(task), daily: isTodayOn(task, key) && isAutoMark(task) };
    ready.push({ ...p, score: scoreOf(p, today) });
  }
  const no = (p: PoolTask) => todayNoOf(p.task, key) ?? 99;
  ready.sort((a, b) => b.score - a.score || no(a) - no(b) || (a.task.seq ?? 0) - (b.task.seq ?? 0));
  return { ready, blocked };
}

/** 秘書の回に渡す候補 */
export const eveningCandidates = (pool: EveningPool): PoolTask[] => pool.ready.slice(0, EVENING_CANDIDATES);

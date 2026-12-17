import { inArray, notInArray } from "drizzle-orm";
import { getDb } from "../db";
import { categoryOf } from "../frameRules";
import { getFrameSettings } from "../frames";
import { planLabel } from "../planLabel";
import { readyNextSteps, runningPlans, unlocksFor, type NextStep } from "../plans";
import { tasks } from "../schema";
import { themeOverview } from "../themes";
import { addDays, BOTTLENECK_REASON, DUMP_KEEP_DAYS, goalWeekOf, openDumps, suggest, weekResult, type DayPlan, type Goal, type ThreePick, type ThreeTask, type WeekResult } from "../todayThree";
import { dayPlans, getDayPlan, listGoals } from "./store";
import { weekPromptHidden } from "./promptHide";
import { activeBottlenecks, resolveFinished } from "../chief/bottleneck";
import { humanNudgeLine } from "../chief/nudge";
import { getTask } from "../tasks";

/**
 * 今の詰まり(#1348)のタスクと、案の理由の文。人間の番でつついた時は「今の詰まり・止まって 3日・資料が無い」。
 * 案に入るのは、人間が今すぐ動ける物だけ(AI の担当・他者待ちは、今日の3つの決まりで外れる)
 */
export function bottleneckReasons(now = new Date()): Record<string, string> {
  resolveFinished(now);
  const out: Record<string, string> = {};
  for (const b of activeBottlenecks()) {
    const line = humanNudgeLine(b, getTask(b.taskId), now);
    out[b.taskId] = line ? `${BOTTLENECK_REASON}・${line}` : BOTTLENECK_REASON;
  }
  return out;
}

/**
 * 今日の3つ(#730)のカードに出す物を、1回で集める(app/api/three の GET)。
 * 朝は案、日中は決めた3つと印、夜は「今日をしめる」、週の始め(日曜。夜も)は先週の結果と今週の目標の候補
 */

/** 今週の目標の候補。今年の目標・走っている計画の次の段・締切の近い物から作る */
export interface GoalCandidate {
  text: string;
  taskId: string | null;
  plan: string | null;
  from: "year" | "plan" | "due";
}

export interface ThreeOverview {
  date: string;
  evening: boolean;
  weekStart: string;
  year: string;
  themes: { id: string; name: string }[];
  plan: DayPlan | null;
  /** その日と前の日の3つのタスクの、今の状態(印に使う) */
  status: Record<string, string>;
  /** 前の日に決めた3つの結果(次の朝のカードの頭に1行で出す) */
  yesterday: { date: string; picked: number; done: number; closed: boolean } | null;
  /** 決める前の案。決めた後は null */
  /** rest は「替える」の下の「ほかのタスク」(#946) */
  suggestion: { picks: ThreePick[]; more: ThreePick[]; rest: ThreePick[] } | null;
  weekGoals: Goal[];
  yearGoals: Goal[];
  /**
   * 3つと候補のタスクごとの、済んだら次にやる段(#878)。走っている計画の段だけ。
   * 今日の1つが、計画のどこを進めるのかを見せる(「済むと → 次: 〇〇」)
   */
  unlocks: Record<string, NextStep>;
  /**
   * 朝と日中と、日曜の夜(#1164)。先週の結果と、テーマごとの今週の目標の候補。
   * 「決めた」(その週)・「あとで」(その日)を押した後は出さない。印はデータベースに残し、どの端末でも同じにする(#1496)
   */
  weekPrompt: { lastWeek: WeekResult; candidates: Record<string, GoalCandidate[]> } | null;
}

/** 候補はテーマごとに4つまで */
const CANDIDATES = 4;
/** 締切の近い物の範囲(今週の目標の候補) */
const DUE_DAYS = 14;

const parseTags = (raw: string | null): string[] => {
  try {
    const v = JSON.parse(raw ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};

function statuses(ids: string[]): Record<string, string> {
  if (!ids.length) return {};
  const rows = getDb().select({ id: tasks.id, status: tasks.status }).from(tasks).where(inArray(tasks.id, ids)).all();
  return Object.fromEntries(rows.map((r) => [r.id, r.status]));
}
const pickIds = (...plans: (DayPlan | null)[]) => plans.flatMap((p) => (p?.picks ?? []).map((x) => x.taskId).filter((x): x is string => !!x));

export function threeOverview(date: string, evening: boolean): ThreeOverview {
  const settings = getFrameSettings();
  const weekStart = goalWeekOf(date);
  const year = date.slice(0, 4);
  const plan = getDayPlan(date);
  const prev = getDayPlan(addDays(date, -1));
  const status = statuses(pickIds(plan, prev));
  const weekGoals = listGoals("week", weekStart);
  const yearGoals = listGoals("year", year);

  const plans = runningPlans();
  let suggestion: ThreeOverview["suggestion"] = null;
  if (!plan?.decidedAt) {
    const rows = getDb().select().from(tasks).where(notInArray(tasks.status, ["done", "archived"])).all();
    const info = new Map(rows.map((r) => [r.id, { id: r.id, parentId: r.parentId, title: r.title, tags: parseTags(r.tags), project: r.project }]));
    const list: ThreeTask[] = rows.map((r) => ({
      id: r.id,
      seq: r.seq,
      title: r.title,
      status: r.status,
      assigneeType: r.assigneeType,
      waitingFor: r.waitingFor,
      dueDate: r.dueDate,
      scheduledDate: r.scheduledDate,
      timeBlockStart: r.timeBlockStart,
      priority: r.priority,
      createdAt: r.createdAt,
      reportedAt: r.reportedAt,
      span: r.span,
      sortOrder: r.sortOrder,
    }));
    // 前の日に決めた3つは「昨日の残り」の候補。済んだ物と Archive は案の母集合(上の rows)に無いので、ここで外さなくてよい。
    // 決めずに終わった日(「これでいく」を押していない)は、残りを作らない
    const leftover = prev?.decidedAt ? pickIds(prev) : [];
    suggestion = suggest(list, {
      date,
      leftover,
      weekGoals,
      // まだ選んでいない夜の書き出し(前の夜だけでなく、DUMP_KEEP_DAYS 日まで。31回目)
      dumps: openDumps(dayPlans(addDays(date, -DUMP_KEEP_DAYS), date), date),
      categoryOf: (t) => {
        const i = info.get(t.id);
        return i ? categoryOf(i, settings) : null;
      },
      planNext: readyNextSteps(plans),
      bottlenecks: bottleneckReasons(),
    });
  }
  // 3つ・案・候補に加え、走っている計画の次の段も(ホームの「今日に入れる」で入った時に、すぐ出せるように)
  const unlocks = unlocksFor(
    [
      ...pickIds(plan),
      ...[...(suggestion?.picks ?? []), ...(suggestion?.more ?? []), ...(suggestion?.rest ?? [])].map((p) => p.taskId).filter((x): x is string => !!x),
      ...plans.map((p) => p.next?.id).filter((x): x is string => !!x),
    ],
    plans
  );

  const yesterday =
    prev?.decidedAt && prev.picks.length
      ? { date: prev.date, picked: prev.picks.length, done: pickIds(prev).filter((id) => status[id] === "done").length, closed: !!prev.closedAt }
      : null;

  let weekPrompt: ThreeOverview["weekPrompt"] = null;
  // 日曜の夜は、週の始めの夜。人間はここで今週の目標を書く(#1164)。ほかの夜は「今日をしめる」だけにする
  if ((!evening || weekStart === date) && !weekPromptHidden(date)) {
    const lastStart = addDays(weekStart, -7);
    const last = dayPlans(lastStart, addDays(lastStart, 6));
    const lastStatus = statuses(pickIds(...last));
    const doneIds = new Set(Object.entries(lastStatus).filter(([, s]) => s === "done").map(([id]) => id));
    const candidates: Record<string, GoalCandidate[]> = {};
    const dueLimit = addDays(date, DUE_DAYS);
    for (const theme of themeOverview(settings)) {
      if (!theme.id) continue;
      const list: GoalCandidate[] = [];
      const yg = yearGoals.find((g) => g.category === theme.id);
      if (yg) list.push({ text: yg.text, taskId: yg.taskId, plan: yg.plan, from: "year" });
      for (const p of theme.plans) {
        if (!p.next) continue;
        const name = p.kind === "label" ? `【${p.title}】` : p.title;
        list.push({ text: `${name} ${p.next.title.replace(/^【[^】]*】\s*/, "")}`, taskId: p.next.id, plan: p.kind === "label" ? p.title : planLabel(p.next.title), from: "plan" });
      }
      for (const s of theme.singles) {
        if (s.dueDate && s.dueDate <= dueLimit) list.push({ text: s.title, taskId: s.id, plan: planLabel(s.title), from: "due" });
      }
      if (list.length) candidates[theme.id] = list.slice(0, CANDIDATES);
    }
    weekPrompt = { lastWeek: weekResult(last, doneIds), candidates };
  }

  return {
    date,
    evening,
    weekStart,
    year,
    themes: settings.categories.map((c) => ({ id: c.id, name: c.name })),
    plan,
    status,
    yesterday,
    suggestion,
    weekGoals,
    yearGoals,
    unlocks,
    weekPrompt,
  };
}

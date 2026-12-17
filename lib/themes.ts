import { and, inArray, notInArray } from "drizzle-orm";
import { getDb } from "./db";
import { categoryOf, type FrameSettings } from "./frameRules";
import { getFrameSettings } from "./frames";
import { planNotes, type PlanNote } from "./planNotes";
import { runningPlans, type RunningPlan } from "./plans";
import { tasks } from "./schema";

/**
 * テーマのページ(#736)。テーマ(時間の枠の設定にあるテーマ。前は「カテゴリ」と呼んだ)ごとに、
 * 走っている計画(段の並び・進み具合・次の段・メモ)と、計画に入っていないタスク(単発)をまとめる。
 * 人間は「どういう計画でタスクを切るか・切っているかを、テーマ単体の切り口で整理・閲覧できる場所がない」と書いた。
 * テーマ = 時間の枠のテーマ、と人間が決めた。各タスクには番号とリンクを付ける(人間の注文)
 */

export interface ThemePlan extends RunningPlan {
  note: PlanNote | null;
}

export interface SingleTask {
  id: string;
  seq: number | null;
  title: string;
  status: string;
  assigneeType: string;
  dueDate: string | null;
  scheduledDate: string | null;
  priority: number | null;
}

export interface ThemeSummary {
  /** テーマの ID。どのテーマにも入らない物は null */
  id: string | null;
  name: string;
  plans: ThemePlan[];
  singles: SingleTask[];
  /** 計画の段の、済んだ数と全部の数 */
  done: number;
  total: number;
}

/** 単発に出す置き場。Inbox(未整理)・Backlog(いつか)・済み・Archive は出さない */
const SINGLE_STATUSES = ["todo", "doing", "waiting"];

interface Classifiable {
  id?: string;
  parentId?: string | null;
  title: string;
  tags: string[];
  project: string | null;
}

/**
 * 計画のテーマ: 段のタスクのテーマのうち、いちばん多い物。同じ数なら、設定の並びで先のテーマ。
 * どの段もテーマに入らなければ null
 */
export function planTheme(steps: Classifiable[], settings: FrameSettings): string | null {
  const counts = new Map<string, number>();
  for (const s of steps) {
    const c = categoryOf(s, settings);
    if (c) counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  if (counts.size === 0) return null;
  const order = new Map(settings.categories.map((c, i) => [c.id, i]));
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || (order.get(a[0]) ?? 99) - (order.get(b[0]) ?? 99))[0][0];
}

const parseTags = (raw: string | null): string[] => {
  try {
    const v = JSON.parse(raw ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};

/** 単発の並び: 締切の近い順 → 予定日の近い順 → 優先度 → 番号 */
const bySingle = (a: SingleTask, b: SingleTask) =>
  (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") ||
  (a.scheduledDate ?? "9999").localeCompare(b.scheduledDate ?? "9999") ||
  (a.priority ?? 9) - (b.priority ?? 9) ||
  (a.seq ?? 0) - (b.seq ?? 0);

/** 計画の並び: 次の段の締切が近い順(runningPlans の並び)を保つ */
/** 計画の段(と親)の、テーマを決めるのに使う欄。stepIds は段と親の id */
function stepInfo(plans: RunningPlan[]): { stepIds: string[]; info: Map<string, Classifiable> } {
  const stepIds = [...new Set(plans.flatMap((p) => [...p.steps.map((s) => s.id), ...(p.parentId ? [p.parentId] : [])]))];
  const info = new Map(
    (stepIds.length
      ? getDb()
          .select({ id: tasks.id, parentId: tasks.parentId, title: tasks.title, tags: tasks.tags, project: tasks.project })
          .from(tasks)
          .where(inArray(tasks.id, stepIds))
          .all()
      : []
    ).map((r) => [r.id, { id: r.id, parentId: r.parentId, title: r.title, tags: parseTags(r.tags), project: r.project }])
  );
  return { stepIds, info };
}

/**
 * 計画ごとのテーマ(#1483 の D)。計画の key → テーマの id(どのテーマにも入らなければ null)。
 * テーマのページと同じ決め方(planTheme)。ホームの目標の欄が、テーマの行の下に計画を入れるのに使う
 */
export function planThemes(plans: RunningPlan[], settings: FrameSettings = getFrameSettings()): Map<string, string | null> {
  const { info } = stepInfo(plans);
  return new Map(plans.map((p) => [p.key, planTheme(p.steps.flatMap((s) => info.get(s.id) ?? []), settings)]));
}

export function themeOverview(settings: FrameSettings = getFrameSettings()): ThemeSummary[] {
  const plans = runningPlans();
  const { stepIds, info } = stepInfo(plans);
  const db = getDb();
  const notes = planNotes(plans.map((p) => p.key));
  const singlesRows = db
    .select({
      id: tasks.id,
      seq: tasks.seq,
      title: tasks.title,
      status: tasks.status,
      assigneeType: tasks.assigneeType,
      dueDate: tasks.dueDate,
      scheduledDate: tasks.scheduledDate,
      priority: tasks.priority,
      tags: tasks.tags,
      project: tasks.project,
      parentId: tasks.parentId,
    })
    .from(tasks)
    .where(and(inArray(tasks.status, SINGLE_STATUSES), stepIds.length ? notInArray(tasks.id, stepIds) : undefined))
    .all();

  const themes: ThemeSummary[] = settings.categories.map((c) => ({ id: c.id, name: c.name, plans: [], singles: [], done: 0, total: 0 }));
  const none: ThemeSummary = { id: null, name: "テーマなし", plans: [], singles: [], done: 0, total: 0 };
  const byId = new Map(themes.map((t) => [t.id, t]));
  const pick = (id: string | null) => (id && byId.get(id)) || none;

  for (const p of plans) {
    const steps: Classifiable[] = p.steps.flatMap((s) => info.get(s.id) ?? []);
    const theme = pick(planTheme(steps, settings));
    theme.plans.push({ ...p, note: notes.get(p.key) ?? null });
    theme.done += p.done;
    theme.total += p.total;
  }
  for (const r of singlesRows) {
    const theme = pick(categoryOf({ id: r.id, parentId: r.parentId, title: r.title, tags: parseTags(r.tags), project: r.project }, settings));
    theme.singles.push({
      id: r.id,
      seq: r.seq,
      title: r.title,
      status: r.status,
      assigneeType: r.assigneeType,
      dueDate: r.dueDate,
      scheduledDate: r.scheduledDate,
      priority: r.priority,
    });
  }
  for (const t of [...themes, none]) t.singles.sort(bySingle);
  return none.plans.length || none.singles.length ? [...themes, none] : themes;
}

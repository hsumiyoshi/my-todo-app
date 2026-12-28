import { categoryOf } from "./frameRules";
import { getFrameSettings } from "./frames";
import { planLabel, withoutPlanLabel } from "./planLabel";
import { runningPlans, type RunningPlan } from "./plans";
import { getTask, updateTask, ValidationError } from "./tasks";
import { readThemeFixes, writeThemeFixes, type PlanPin, type ThemeFixes } from "./themeFixes";
import { themeOverview } from "./themes";

/**
 * テーマのページで、人間が紐づけを手で直す(#752)。人間が「作る(この形で)」を選んだ形。
 * - 計画の「テーマを変える」: 【名前】の計画は計画名に、親子の計画は親に、前提のつながりの計画は段ごとに、テーマを付ける
 * - 計画に入っていないタスクの「テーマを変える」: そのタスク1件にテーマを付ける
 * - 「計画に入れる」: 【名前】の計画は題名の頭に【名前】を付け、親子の計画は親を付ける
 * - 「計画から外す」: 【名前】を外すか、親を外す。外した後も、同じテーマに残す(テーマが変わる時は、テーマも付ける)
 * - 前提のつながりの計画は、入れる・外すを扱わない(つながりは、前提の欄で直す)
 * 直した物は、AIの自動の決まり(ルール)より先に効く。計画に入れた・外したタスクは、AIが【名前】と親を書き換えられない(lib/tasks.ts)
 * 書けるのは人間だけ(API で断る)
 */

const nowIso = () => new Date().toISOString();

function planByKey(key: string): RunningPlan {
  const plan = runningPlans().find((p) => p.key === key);
  if (!plan) throw new ValidationError("その計画は見つかりません(済んだか、タスクが1件になった計画は、直せません)");
  return plan;
}

function assertTheme(categoryId: string) {
  if (!getFrameSettings().categories.some((c) => c.id === categoryId)) throw new ValidationError("そのテーマはありません");
}

const planName = (p: RunningPlan) => (p.kind === "label" ? `【${p.title}】` : p.title);

/** タスク1件のテーマを直す。categoryId が空なら、直しを消す(ルールで決まる形に戻す) */
export function setTaskTheme(taskId: string, categoryId: string): ThemeFixes {
  if (!getTask(taskId)) throw new ValidationError("そのタスクはありません");
  const f = readThemeFixes();
  if (categoryId) {
    assertTheme(categoryId);
    f.tasks[taskId] = categoryId;
  } else delete f.tasks[taskId];
  writeThemeFixes(f);
  return f;
}

/** 計画のテーマを直す。categoryId が空なら、直しを消す */
export function setPlanTheme(planKey: string, categoryId: string): ThemeFixes {
  const plan = planByKey(planKey);
  if (categoryId) assertTheme(categoryId);
  const f = readThemeFixes();
  const put = (map: Record<string, string>, key: string) => {
    if (categoryId) map[key] = categoryId;
    else delete map[key];
  };
  if (plan.kind === "label") put(f.labels, plan.title);
  else if (plan.kind === "parent" && plan.parentId) put(f.tasks, plan.parentId);
  else for (const s of plan.steps) put(f.tasks, s.id);
  writeThemeFixes(f);
  return f;
}

/** 画面に出ているテーマ。計画の段は、計画のテーマ(段のテーマのうち一番多い物)に出る */
function shownTheme(taskId: string, planKey: string | null): string | null {
  for (const t of themeOverview()) {
    if (planKey ? t.plans.some((p) => p.key === planKey) : t.singles.some((s) => s.id === taskId)) return t.id;
  }
  return null;
}

/** 入れた・外した記録を残す。2回目は、最初の形(before)を残し、後の形だけ替える。元の形に戻ったら記録を消す */
function pin(f: ThemeFixes, next: Omit<PlanPin, "before" | "at"> & { before: PlanPin["before"] }) {
  const old = f.plans.find((p) => p.taskId === next.taskId);
  const before = old?.before ?? next.before;
  const addedTheme = next.addedTheme || !!old?.addedTheme;
  f.plans = f.plans.filter((p) => p.taskId !== next.taskId);
  if (before.title === next.after.title && before.parentId === next.after.parentId) {
    // 元の形に戻った。途中で足したテーマも消す(人間が前に付けていたテーマは、足した物でないので残る)
    if (addedTheme) delete f.tasks[next.taskId];
    return;
  }
  f.plans.push({ ...next, before, addedTheme, at: nowIso() });
}

/** 計画に入っていないタスクを、計画に入れる */
export function joinPlan(taskId: string, planKey: string): ThemeFixes {
  const task = getTask(taskId);
  if (!task) throw new ValidationError("そのタスクはありません");
  const plan = planByKey(planKey);
  if (plan.steps.some((s) => s.id === taskId) || plan.parentId === taskId) throw new ValidationError("もうその計画に入っています");
  if (plan.kind === "deps") throw new ValidationError("前提のつながりの計画には、ここから入れられません(前提の欄でつなぎます)");
  const before = { title: task.title, parentId: task.parentId ?? null };
  if (plan.kind === "label") {
    const bare = task.title.trim().replace(/^【[^】]*】\s*/, "") || task.title;
    updateTask(taskId, { title: `【${plan.title}】${bare}` }, "human");
  } else {
    updateTask(taskId, { parentId: plan.parentId! }, "human");
  }
  const now = getTask(taskId)!;
  const f = readThemeFixes();
  pin(f, { taskId, action: "join", plan: planName(plan), before, after: { title: now.title, parentId: now.parentId ?? null }, addedTheme: false });
  writeThemeFixes(f);
  return f;
}

/** 計画の段を、計画から外す。外した後も、今出ているテーマに残す */
export function leavePlan(taskId: string, planKey: string): ThemeFixes {
  const task = getTask(taskId);
  if (!task) throw new ValidationError("そのタスクはありません");
  const plan = planByKey(planKey);
  if (!plan.steps.some((s) => s.id === taskId)) throw new ValidationError("そのタスクは、その計画のタスクではありません");
  if (plan.kind === "deps") throw new ValidationError("前提のつながりの計画からは、ここから外せません(前提の欄で外します)");
  if (plan.kind === "label" && planLabel(task.title) !== plan.title) throw new ValidationError("題名の頭に、その計画の【名前】がありません");
  const theme = shownTheme(taskId, planKey);
  const before = { title: task.title, parentId: task.parentId ?? null };
  if (plan.kind === "label") updateTask(taskId, { title: withoutPlanLabel(task.title, plan.title) }, "human");
  else updateTask(taskId, { parentId: "" }, "human");
  const now = getTask(taskId)!;
  const f = readThemeFixes();
  // 外すとテーマが変わる時は(【名前】のルールで入っていた時など)、今のテーマを付けて残す
  const settings = getFrameSettings();
  const after = categoryOf({ id: now.id, parentId: now.parentId ?? null, title: now.title, tags: now.tags ?? [], project: now.project ?? null }, settings);
  const addedTheme = !!theme && after !== theme && !f.tasks[taskId];
  if (addedTheme) f.tasks[taskId] = theme!;
  pin(f, { taskId, action: "leave", plan: planName(plan), before, after: { title: now.title, parentId: now.parentId ?? null }, addedTheme });
  writeThemeFixes(f);
  return f;
}

/**
 * 直しを戻す。テーマの直しは消すだけ。計画の出入りは、題名と親を前の形に戻す
 * (直した後に人間が別に書き換えた欄は、そのままにする)
 */
export function undoFix(kind: "task" | "label" | "plan", key: string): ThemeFixes {
  const f = readThemeFixes();
  if (kind === "task") delete f.tasks[key];
  else if (kind === "label") delete f.labels[key];
  else {
    const p = f.plans.find((x) => x.taskId === key);
    if (!p) throw new ValidationError("その直しはありません");
    const task = getTask(key);
    if (task) {
      const patch: { title?: string; parentId?: string } = {};
      if (task.title === p.after.title && p.before.title !== p.after.title) patch.title = p.before.title;
      if ((task.parentId ?? null) === p.after.parentId && p.before.parentId !== p.after.parentId) patch.parentId = p.before.parentId ?? "";
      f.plans = f.plans.filter((x) => x.taskId !== key);
      if (p.addedTheme) delete f.tasks[key];
      writeThemeFixes(f);
      if (Object.keys(patch).length) updateTask(key, patch, "human");
      return readThemeFixes();
    }
    f.plans = f.plans.filter((x) => x.taskId !== key);
    if (p.addedTheme) delete f.tasks[key];
  }
  writeThemeFixes(f);
  return f;
}

export interface FixList {
  tasks: { taskId: string; seq: number | null; title: string; categoryId: string }[];
  labels: { label: string; categoryId: string }[];
  plans: (PlanPin & { seq: number | null; title: string })[];
}

/** 設定の画面の「手で直した物」に出す一覧。消えたタスクの直しは出さない */
export function listFixes(): FixList {
  const f = readThemeFixes();
  const tasks = Object.entries(f.tasks).flatMap(([taskId, categoryId]) => {
    const t = getTask(taskId);
    return t ? [{ taskId, seq: t.seq ?? null, title: t.title, categoryId }] : [];
  });
  const labels = Object.entries(f.labels).map(([label, categoryId]) => ({ label, categoryId }));
  const plans = f.plans.flatMap((p) => {
    const t = getTask(p.taskId);
    return t ? [{ ...p, seq: t.seq ?? null, title: t.title }] : [];
  });
  return { tasks, labels, plans };
}

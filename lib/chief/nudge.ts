/**
 * 秘書長の作る順の3(#1348)の、つつく(催促)。今の詰まりのタスクだけを、24時間に1回まで、毎時の仕事(lib/reminderJob.ts)でつつく。
 *
 * - 見る物: 期限(期限か予定日を過ぎた・2日の内)・資料(人間の担当で、手順もリンクも写真も無い)・決める材料(AI の担当で、終わりの条件が無い)
 * - AI の番で24時間動いていない時: 秘書長がタスクにコメントを書く(actor は chief。人間のコメントにも、AI の返事にも数えない)。
 *   次に何をするかを聞き、足りない物を並べる
 * - 人間の番の時: 通知は送らない(通知は人間が選ぶ)。計画の行に「止まって N日・資料が無い」の1行を出す(前は今日の3つの案にも出した。#1477 でやめた)
 * - つつかない時: 解けた・他者待ち・「あとで」・待ちにした・趣味の計画(#1339。決してつつかない)・本人だけの質問がある・
 *   人間が「違う」を押した詰まり・24時間の内につついた・24時間の内に動いた・答えの無いつつきが3つたまった
 * - つついた事は chief_nudges に残す(クローンの画面で数と1件ずつを見る。「違う」も押せる)
 */
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { getTask, logActivity, todayStr, ValidationError, type Task } from "../tasks";
import { asideItems } from "../aside";
import { waitingItems } from "../waitOn";
import { isWaitingOn } from "../place";
import { attachmentCounts } from "../attachments";
import { runningPlans, type RunningPlan } from "../plans";
import { addDays } from "../todayThree";
import { CHIEF_ACTOR } from "../clone/chiefRules";
import { activeBottlenecks, getBottleneck, movedSince, ownerOf, resolveFinished, type Bottleneck } from "./bottleneck";

/** 同じ詰まりをつつく間(24時間に1回まで) */
export const NUDGE_SPACING_MS = 24 * 3_600_000;
/** これだけ動いていなければ、つつく */
export const NUDGE_IDLE_MS = 24 * 3_600_000;
/** 期限・予定日がこの日数の内なら「期限」を足りない物に入れる */
export const DUE_SOON_DAYS = 2;
/** 答えの無いつつきがこれだけたまったら、動くまでつつかない(コメントで埋めない。開発AI が足した) */
export const NUDGE_MAX_UNANSWERED = 3;
/** 趣味の持ち場。秘書長は決してつつかない(#1339) */
export const HOBBY_PROJECT = "hobby";

export type MissingKey = "due" | "material" | "acceptance";
export interface Missing {
  key: MissingKey;
  label: string;
}

export interface Nudge {
  id: number;
  bottleneckId: number;
  taskId: string;
  owner: "ai" | "human";
  line: string;
  missing: MissingKey[];
  at: string;
  wrongAt: string | null;
}

type Row = { id: number; bottleneck_id: number; task_id: string; owner: string; line: string; missing: string; at: string; wrong_at: string | null };
const toNudge = (r: Row): Nudge => {
  let missing: MissingKey[] = [];
  try {
    const v = JSON.parse(r.missing);
    if (Array.isArray(v)) missing = v.filter((x): x is MissingKey => x === "due" || x === "material" || x === "acceptance");
  } catch {
    // 壊れていれば、足りない物は無い事にする
  }
  return { id: r.id, bottleneckId: r.bottleneck_id, taskId: r.task_id, owner: r.owner === "ai" ? "ai" : "human", line: r.line, missing, at: r.at, wrongAt: r.wrong_at };
};

const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

/**
 * 足りない物。期限(期限か予定日が、過ぎたか2日の内)・資料(人間の担当で、手順もリンクも写真も無い)・
 * 決める材料(AI の担当で、終わりの条件が無い)
 */
export function missingOf(t: Pick<Task, "id" | "assigneeType" | "dueDate" | "scheduledDate" | "steps" | "links" | "acceptance">, today = todayStr()): Missing[] {
  const out: Missing[] = [];
  const soon = addDays(today, DUE_SOON_DAYS);
  if (t.dueDate && t.dueDate <= soon) out.push({ key: "due", label: t.dueDate < today ? `期限 ${md(t.dueDate)} を過ぎた` : `期限 ${md(t.dueDate)}` });
  else if (t.scheduledDate && t.scheduledDate <= soon) out.push({ key: "due", label: t.scheduledDate < today ? `予定日 ${md(t.scheduledDate)} を過ぎた` : `予定日 ${md(t.scheduledDate)}` });
  if (t.assigneeType !== "ai" && t.steps.length === 0 && t.links.length === 0 && !attachmentCounts([t.id]).get(t.id)) out.push({ key: "material", label: "資料が無い" });
  if (t.assigneeType === "ai" && !(t.acceptance ?? "").trim()) out.push({ key: "acceptance", label: "終わりの条件が無い" });
  return out;
}

/** 動いていない日数(つついた時の1行に出す)。24時間で1日 */
export function idleDaysOf(b: Pick<Bottleneck, "taskId" | "setAt">, now = new Date()): number {
  return Math.max(1, Math.floor((now.getTime() - Date.parse(movedSince(b))) / 86_400_000));
}

/** 画面に出す1行。「止まって 3日・資料が無い・期限 12/20」 */
export function nudgeLine(days: number, missing: Missing[]): string {
  return [`止まって ${days}日`, ...missing.map((m) => m.label)].join("・");
}

/** 計画の段(と親)に、趣味の持ち場の物があるか。趣味の計画は決してつつかない(#1339) */
export function hobbyPlan(taskIds: string[]): boolean {
  if (!taskIds.length) return false;
  return !!getDb().get(
    sql`SELECT 1 AS n FROM tasks WHERE project = ${HOBBY_PROJECT} AND id IN (${sql.join(
      taskIds.map((id) => sql`${id}`),
      sql`, `
    )}) LIMIT 1`
  );
}

/** 本人だけ(#1336)の、答えていない質問があるか。本人が決める事なので、秘書長はつつかず、提案もしない */
export function humanOnlyOpen(taskId: string): boolean {
  return !!getDb().get(sql`SELECT 1 AS n FROM questions WHERE task_id = ${taskId} AND answered_at IS NULL AND human_only = 1 LIMIT 1`);
}

/** 詰まりの計画の、段のタスク(と親)。計画が見つからなければ、詰まりのタスクだけ */
export function planTaskIds(b: Pick<Bottleneck, "planKey" | "taskId">, plans: RunningPlan[]): string[] {
  const plan = plans.find((p) => p.key === b.planKey) ?? plans.find((p) => p.steps.some((s) => s.id === b.taskId));
  if (!plan) return [b.taskId];
  return [...plan.steps.map((s) => s.id), ...(plan.parentId ? [plan.parentId] : []), b.taskId];
}

/** その詰まりのつつき(新しい順) */
export function nudgesOf(bottleneckId: number): Nudge[] {
  return getDb().all<Row>(sql`SELECT * FROM chief_nudges WHERE bottleneck_id = ${bottleneckId} ORDER BY at DESC, id DESC`).map(toNudge);
}

/** 最後に動いた後の、答えの無いつつき(「違う」を押した物は入れない) */
export function unansweredNudges(b: Pick<Bottleneck, "id" | "taskId" | "setAt">): Nudge[] {
  const since = movedSince(b);
  return nudgesOf(b.id).filter((n) => n.at > since && !n.wrongAt);
}

/**
 * 秘書長が、その詰まりに手を出さない訳(つつくのも、提案するのも)。手を出してよければ null。
 * planIds は計画の段(趣味の計画かを見る)
 */
export function chiefStop(b: Bottleneck, task: Task | null, planIds: string[], now = new Date()): string | null {
  if (!task || task.status === "done" || task.status === "archived") return "解けた";
  if (b.quietAt) return "人間が「違う」と言った詰まり";
  if (task.project === HOBBY_PROJECT || hobbyPlan(planIds)) return "趣味の計画(#1339)";
  if (isWaitingOn(task)) return "他者待ち";
  if (asideItems([task.id], now.getTime()).has(task.id)) return "「あとで」にしまってある";
  if (waitingItems([task.id]).has(task.id)) return "待ちにしてある(前提が済んでいない)";
  if (humanOnlyOpen(task.id)) return "本人だけの質問がある";
  return null;
}

/**
 * 詰まりを、つつかない訳。つついてよければ null。手を出さない訳(chiefStop)に、間と動きを足して見る
 */
export function nudgeHold(b: Bottleneck, task: Task | null, planIds: string[], now = new Date()): string | null {
  const stop = chiefStop(b, task, planIds, now);
  if (stop) return stop;
  const last = nudgesOf(b.id)[0];
  if (last && now.getTime() - Date.parse(last.at) < NUDGE_SPACING_MS) return "24時間の内につついた";
  if (now.getTime() - Date.parse(movedSince(b)) < NUDGE_IDLE_MS) return "24時間の内に動いた";
  if (unansweredNudges(b).length >= NUDGE_MAX_UNANSWERED) return "答えの無いつつきが3つたまった";
  return null;
}

/** AI の番の時に、秘書長がタスクに書くコメント。人間のコメントではない事を、頭に書く */
export function nudgeComment(task: Pick<Task, "seq" | "title">, planTitle: string, days: number, missing: Missing[]): string {
  return [
    "秘書より(人間のコメントではありません)",
    `#${task.seq}「${task.title}」は、計画「${planTitle}」の今の詰まりです。${days}日、動きがありません。`,
    "次に何をしますか。止まっている訳があれば、それも書いてください。",
    ...(missing.length ? [`足りない物: ${missing.map((m) => m.label).join("・")}`] : []),
    "add_comment で返してください。返すか、タスクが動くと、つつくのを止めます。",
  ].join("\n");
}

function addNudge(b: Bottleneck, owner: "ai" | "human", line: string, missing: Missing[], now: Date): Nudge {
  const id = getDb().get<{ id: number }>(
    sql`INSERT INTO chief_nudges (bottleneck_id, task_id, owner, line, missing, at) VALUES (${b.id}, ${b.taskId}, ${owner}, ${line}, ${JSON.stringify(missing.map((m) => m.key))}, ${now.toISOString()}) RETURNING id`
  )!.id;
  return getNudge(id)!;
}

export function getNudge(id: number): Nudge | null {
  const r = getDb().get<Row>(sql`SELECT * FROM chief_nudges WHERE id = ${id}`);
  return r ? toNudge(r) : null;
}

/**
 * 毎時のつつき。解けた詰まりを閉じてから、今の詰まりを1つずつ見る。つついた物を返す。
 * AI の番ならタスクに秘書長のコメントを書き、人間の番なら記録だけを残す(画面が1行を出す)。通知は送らない
 */
export function runChiefNudges(now = new Date(), plans: RunningPlan[] = runningPlans()): Nudge[] {
  resolveFinished(now);
  const out: Nudge[] = [];
  const today = now.toLocaleDateString("sv-SE");
  for (const b of activeBottlenecks()) {
    const task = getTask(b.taskId);
    if (nudgeHold(b, task, planTaskIds(b, plans), now)) continue;
    const t = task!;
    const owner = ownerOf(t);
    const missing = missingOf(t, today);
    const days = idleDaysOf(b, now);
    const line = nudgeLine(days, missing);
    if (owner === "ai") logActivity(t.id, CHIEF_ACTOR, "comment", { text: nudgeComment(t, b.planTitle, days, missing), kind: "note", chief: true });
    out.push(addNudge(b, owner, line, missing, now));
  }
  return out;
}

/**
 * 画面に出す、人間の番のつつきの1行(今の値で作り直す)。最後に動いた後につついていて、人間の番の時だけ。無ければ null
 */
export function humanNudgeLine(b: Bottleneck, task: Task | null, now = new Date()): string | null {
  if (!task || task.status === "done" || task.status === "archived" || b.quietAt) return null;
  if (ownerOf(task) !== "human" || unansweredNudges(b).length === 0) return null;
  return nudgeLine(idleDaysOf(b, now), missingOf(task, now.toLocaleDateString("sv-SE")));
}

/**
 * つつきに「違う」(人間だけ)。その詰まりは、もうつつかず、提案も出さない(quiet_at)。2回目は断る
 */
export function markNudgeWrong(id: number, now = new Date()): Nudge {
  const db = getDb();
  return db.transaction(() => {
    const n = getNudge(id);
    if (!n) throw new ValidationError("つついた記録が見つかりません");
    if (n.wrongAt) throw new ValidationError("もう「違う」を押してあります");
    const at = now.toISOString();
    db.run(sql`UPDATE chief_nudges SET wrong_at = ${at} WHERE id = ${id}`);
    const b = getBottleneck(n.bottleneckId);
    if (b && !b.quietAt) db.run(sql`UPDATE chief_bottlenecks SET quiet_at = ${at} WHERE id = ${b.id}`);
    return getNudge(id)!;
  });
}

/** クローンの画面に出す、つつきの新しい物 */
export function recentNudges(limit = 20): Nudge[] {
  return getDb().all<Row>(sql`SELECT * FROM chief_nudges ORDER BY at DESC, id DESC LIMIT ${limit}`).map(toNudge);
}

/** つついた数(これまで・AI にコメントした・人間に1行を出した・この7日) */
export function nudgeCounts(now = new Date()): { total: number; ai: number; human: number; week: number } {
  const since = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const r = getDb().get<{ total: number; ai: number | null; human: number | null; week: number | null }>(
    sql`SELECT COUNT(*) AS total, SUM(owner = 'ai') AS ai, SUM(owner = 'human') AS human, SUM(at >= ${since}) AS week FROM chief_nudges`
  );
  return { total: r?.total ?? 0, ai: r?.ai ?? 0, human: r?.human ?? 0, week: r?.week ?? 0 };
}

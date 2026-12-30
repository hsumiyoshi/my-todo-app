/**
 * 題名と日付だけの、短い一覧(#1860)。声の会話の AI が使う。
 * ふつうの一覧は、説明・手順・空の欄まで返す。長い中から拾うので、締切を過ぎた物と、毎週の物を言い忘れた。
 * 急ぐ順の4つに分け、先頭にそれぞれの件数を付ける。空の欄は返さない。中身が要る時は、1件ずつ読む
 */
import { calendarDay, isAutoMark } from "./dailyMarkRules";
import { nightHeldTasks } from "./night";
import { placeOf } from "./place";
import { listOpenQuestions } from "./questions";
import { getTask, isReportPending, listTasks, type Task } from "./tasks";
import { todayTasks } from "./todayMark";
import { isTodayOn, sortToday, todayKey } from "./todayMarkRules";
import { voiceKind } from "./voiceMark";
import { yourTurn } from "./waitOn";

/** 急ぐ順。締切を過ぎた物 → 今日が締切 → 予定が今日か過ぎた物 → 今日やるの印だけの物。1件は、初めに合う所に1回だけ出る */
export const TODAY_PARTS = ["overdue", "dueToday", "planned", "marked"] as const;
export type TodayPart = (typeof TODAY_PARTS)[number];
export type Counts = Record<"all" | TodayPart | "done", number>;

/** 今日の物を、4つに分ける。done は、今日やるの印の付いた物のうち、済んだ数 */
export function todayParts(now = new Date(), keep: (t: Task) => boolean = () => true): { day: string; counts: Counts; parts: Record<TodayPart, Task[]> } {
  const day = todayKey(now);
  const marked = todayTasks(now);
  const on = new Set(marked.map((t) => t.id));
  const parts: Record<TodayPart, Task[]> = { overdue: [], dueToday: [], planned: [], marked: [] };
  for (const t of listTasks({ view: "horizon" })) {
    if (!keep(t)) continue;
    if (t.dueDate && t.dueDate < day) parts.overdue.push(t);
    else if (t.dueDate === day) parts.dueToday.push(t);
    // 未整理の物は、予定日だけでは出さない(人間のホームと同じ)
    else if (t.scheduledDate && t.scheduledDate <= day && t.status !== "inbox") parts.planned.push(t);
    else if (on.has(t.id)) parts.marked.push(t);
  }
  const by = (f: (t: Task) => string) => (a: Task, b: Task) => f(a).localeCompare(f(b));
  // 今日やるの順番が先。番号の無い物は、日と時刻の早い順
  const order = (list: Task[], f: (t: Task) => string) => {
    const [mine, rest] = [list.filter((t) => isTodayOn(t, day)), list.filter((t) => !isTodayOn(t, day))];
    return [...sortToday(mine, day), ...rest.sort(by(f))];
  };
  const start = (t: Task) => `${t.scheduledDate ?? "9"} ${t.timeBlockStart ?? "9"} ${String(t.seq).padStart(8, "0")}`;
  parts.overdue.sort(by((t) => `${t.dueDate} ${start(t)}`));
  parts.dueToday = order(parts.dueToday, start);
  parts.planned = order(parts.planned, start);
  parts.marked = sortToday(parts.marked, day);
  const n = (p: TodayPart) => parts[p].length;
  return {
    day,
    counts: {
      all: TODAY_PARTS.reduce((sum, p) => sum + n(p), 0),
      overdue: n("overdue"),
      dueToday: n("dueToday"),
      planned: n("planned"),
      marked: n("marked"),
      done: marked.filter((t) => t.status === "done" && keep(t)).length,
    },
    parts,
  };
}

export interface BriefRow {
  seq: number | null;
  title: string;
  status: string;
  /** human か、担当の AI の名前(名指しが無ければ ai) */
  who: string;
  planned?: string;
  due?: string;
  time?: string;
  /** 見積もり(分) */
  min?: number;
  /** 今日やるの印と、その順番 */
  today?: true;
  no?: number;
  /** 毎日の物(アプリが自動で印を付けた)・期間の物 */
  daily?: true;
  span?: true;
  /** 人間の返事を待っている物 */
  waits?: "質問" | "報告";
}

export function briefRow(t: Task, day = todayKey(new Date())): BriefRow {
  const on = isTodayOn(t, day);
  const waits = isReportPending(t) ? "報告" : t.status === "waiting" ? "質問" : undefined;
  return {
    seq: t.seq,
    title: t.title,
    status: placeOf(t),
    who: t.assigneeType === "ai" ? (t.assigneeId ?? "ai") : "human",
    ...(t.scheduledDate ? { planned: t.scheduledDate } : {}),
    ...(t.dueDate ? { due: t.dueDate } : {}),
    ...(t.timeBlockStart ? { time: t.timeBlockStart.slice(11, 16) } : {}),
    ...(t.estimateMin ? { min: t.estimateMin } : {}),
    ...(on ? { today: true as const } : {}),
    ...(on && t.todayNo ? { no: t.todayNo } : {}),
    ...(on && isAutoMark(t) ? { daily: true as const } : {}),
    ...(t.span ? { span: true as const } : {}),
    ...(waits ? { waits } : {}),
  };
}

/** 今日の一覧。件数が先頭。無い所は返さない */
export function briefToday(now = new Date(), keep?: (t: Task) => boolean) {
  const { day, counts, parts } = todayParts(now, keep);
  return { day, counts, ...Object.fromEntries(TODAY_PARTS.flatMap((p) => (parts[p].length ? [[p, parts[p].map((t) => briefRow(t, day))]] : []))) };
}

/** 返事を待つ、質問と報告。届いた古い順。数は、画面の「あなたの番」と同じ(夜の間に預かっている物・待っている物は入れない) */
export function replies(now = new Date()): { task: Task; kind: "質問" | "報告"; at: string }[] {
  const turn = yourTurn(now.getTime(), { night: true });
  const held = nightHeldTasks(now.getTime());
  const asked = new Set(turn.questions);
  const asks = listOpenQuestions()
    .filter((q) => asked.has(q.taskId) && !held.has(q.taskId))
    .map((q) => ({ id: q.taskId, kind: "質問" as const, at: q.createdAt }));
  const reports = turn.review.map((id) => ({ id, kind: "報告" as const, at: "" }));
  return [...asks, ...reports]
    .flatMap(({ id, kind, at }) => {
      const task = getTask(id);
      return task ? [{ task, kind, at: at || (task.reportedAt ?? "") }] : [];
    })
    .sort((a, b) => a.at.localeCompare(b.at));
}

export function briefReplies(now = new Date(), keep: (t: Task) => boolean = () => true) {
  const day = todayKey(now);
  const list = replies(now).filter((r) => keep(r.task));
  const rows = (kind: string) =>
    list.filter((r) => r.kind === kind).map(({ task: t, at }) => ({
      seq: t.seq,
      title: t.title,
      who: t.assigneeId ?? t.reportedBy?.replace(/^ai:/, "") ?? "ai",
      came: calendarDay(new Date(at)),
      ...(t.dueDate ? { due: t.dueDate } : {}),
      ...(isTodayOn(t, day) ? { today: true as const } : {}),
      // 「声で話す」の印(#1852)
      ...(voiceKind(t) ? { voice: true as const } : {}),
    }));
  const [questions, reports] = [rows("質問"), rows("報告")];
  return { counts: { all: list.length, questions: questions.length, reports: reports.length }, questions, reports };
}

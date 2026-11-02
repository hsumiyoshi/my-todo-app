/**
 * 時刻の無い予定(#451)。日のタイムラインの「終日」の行と、週・月のカレンダーが同じ決まりで選ぶ。
 * 予定日がその日なら「予定」、締切がその日で予定日が別の日なら「締切」。その日に時間枠がある物は、時刻のある物として格子に出すので選ばない。
 * 終日の欄は「予定」の行と「締切」の行に分け、札には相手の日付を添える(#454)
 */

/** 選ぶのに使う項目(画面の ApiTask の一部) */
export interface DatedTask {
  scheduledDate: string | null;
  dueDate: string | null;
  timeBlockStart: string | null;
}

export interface DatedItem<T extends DatedTask = DatedTask> {
  task: T;
  kind: "scheduled" | "due";
}

/** 終日の欄の2行(#454)。日のタイムラインと週の画面で同じ並び */
export const ALLDAY_ROWS = [
  { kind: "scheduled", label: "予定", name: "この日が予定日の物" },
  { kind: "due", label: "締切", name: "この日が締切の物" },
] as const;

/** その日の時刻の無い予定。並びは渡した順 */
export function datedOn<T extends DatedTask>(tasks: T[], day: string): DatedItem<T>[] {
  const out: DatedItem<T>[] = [];
  for (const t of tasks) {
    if (t.timeBlockStart?.startsWith(day)) continue;
    if (t.scheduledDate === day) out.push({ task: t, kind: "scheduled" });
    else if (t.dueDate === day) out.push({ task: t, kind: "due" });
  }
  return out;
}

/** 札に添える相手の日付(#454)。予定の行と締切の行に分かれた同じ件を、日付で結ぶ */
export interface DatedPair {
  /** 「締切 11/5」「締切 当日」「予定 10/30」 */
  text: string;
  /** 予定が締切より後(締切に間に合わない置き方) */
  late: boolean;
}

/** 予定の札には締切の日、締切の札には予定日(無ければ時間枠の日)。相手が無ければ null */
export function pairOf(task: DatedTask, kind: DatedItem["kind"], day: string): DatedPair | null {
  if (kind === "scheduled") {
    if (!task.dueDate) return null;
    return { text: `締切 ${task.dueDate === day ? "当日" : shortDate(task.dueDate, day)}`, late: task.dueDate < day };
  }
  const plan = task.scheduledDate ?? task.timeBlockStart?.slice(0, 10) ?? null;
  if (!plan) return null;
  return { text: `予定 ${shortDate(plan, day)}`, late: plan > day };
}

/** 「11/5」。見ている日と年が違えば「2027/1/5」 */
function shortDate(date: string, day: string): string {
  const [y, m, d] = date.split("-");
  const md = `${Number(m)}/${Number(d)}`;
  return y === day.slice(0, 4) ? md : `${y}/${md}`;
}

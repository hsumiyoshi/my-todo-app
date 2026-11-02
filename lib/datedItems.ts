/**
 * 時刻の無い予定(#451)。日のタイムラインの「終日」の行と、週・月のカレンダーが同じ決まりで選ぶ。
 * 予定日がその日なら「予定」、締切がその日で予定日が別の日なら「締切」。その日に時間枠がある物は、時刻のある物として格子に出すので選ばない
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

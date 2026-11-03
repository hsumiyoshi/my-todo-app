import type { ApiTask } from "./types";

/**
 * 繰り返しの先の回(#473)。次の回は今の回を完了にした時に作るので、それより先の回はデータベースに無い。
 * API(view=timeline・calendar)が数えた日を、表示のためだけの仮のタスクにして、タイムラインに点線で出す。
 * 仮のタスクは運べない。押すと、今開いている回(元のタスク)を開く
 */
export interface ProjectedRecurrence {
  task: ApiTask;
  dates: string[];
}

const PREFIX = "proj:";

/** 表示のためだけの仮のタスクか */
export const isProjected = (t: { id: string }) => t.id.startsWith(PREFIX);

const dayDiff = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * 先の回を仮のタスクにする。id は proj:<元のid>:<日>。
 * 予定日は数えた日、締切は元の回の予定日との差を保つ。元の回の時間枠が起点の日にあれば、同じ時刻に置く
 */
export function projectedTasks(list: ProjectedRecurrence[] | undefined): { tasks: ApiTask[]; source: Map<string, ApiTask> } {
  const tasks: ApiTask[] = [];
  const source = new Map<string, ApiTask>();
  for (const { task, dates } of list ?? []) {
    const base = task.scheduledDate ?? task.dueDate ?? task.timeBlockStart?.slice(0, 10) ?? null;
    if (!base) continue;
    const timed = !!task.timeBlockStart && task.timeBlockStart.slice(0, 10) === base;
    const endSameDay = !!task.timeBlockEnd && task.timeBlockEnd.slice(0, 10) === base;
    for (const date of dates) {
      const v: ApiTask = {
        ...task,
        id: `${PREFIX}${task.id}:${date}`,
        status: "backlog",
        scheduledDate: task.scheduledDate ? date : null,
        dueDate: task.dueDate ? (task.scheduledDate ? addDays(date, dayDiff(task.scheduledDate, task.dueDate)) : date) : null,
        timeBlockStart: timed ? `${date}${task.timeBlockStart!.slice(10)}` : null,
        timeBlockEnd: timed && endSameDay ? `${date}${task.timeBlockEnd!.slice(10)}` : null,
        waitingFor: null,
        claimedBy: null,
        claimedAt: null,
        reportedAt: null,
        reportedBy: null,
        completedAt: null,
      };
      tasks.push(v);
      source.set(v.id, task);
    }
  }
  return { tasks, source };
}

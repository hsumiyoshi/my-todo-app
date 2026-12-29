import { hasSpan } from "./span";
import { isWaitingOn } from "./place";

/**
 * 作業モード(#743)の決まり。画面を左右に分けて作業する時に、1つのタスクだけを半分の幅いっぱいに出す。
 * 人間は「my-todo のタスクはモーダルで開くので、2分割の時に余分な領域が多い」と書き、押して試せる見本を見て「作る」を選んだ。
 * ここは DB を読まない(画面で使う。テストもここを測る)
 */

export interface WorkTask {
  id: string;
  seq: number | null;
  status: string;
  assigneeType: string | null;
  waitingFor?: string | null;
  reportedAt?: string | null;
  scheduledDate: string | null;
  dueDate: string | null;
  timeBlockStart: string | null;
  priority: number | null;
  span?: boolean | null;
  /** 完了した後のやり取り(#1816)の途中 */
  talk?: unknown;
}

/** 手順の済みの印を、端末に覚える鍵。タスクには書かない(人間が決めた) */
export const stepsKey = (taskId: string) => `todo:work:steps:${taskId}`;

/** 端末に覚えた済みの印を読む。形が違う物・手順の数より後の番号は捨てる */
export function parseChecked(raw: string | null, count: number): number[] {
  try {
    const v = JSON.parse(raw ?? "[]");
    if (!Array.isArray(v)) return [];
    return [...new Set(v.filter((x): x is number => Number.isInteger(x) && x >= 0 && x < count))].sort((a, b) => a - b);
  } catch {
    return [];
  }
}

/** 次にやる手順: 済みの印の無い、いちばん上の行。全部済みなら null */
export function nextStep(checked: number[], count: number): number | null {
  for (let i = 0; i < count; i++) if (!checked.includes(i)) return i;
  return null;
}

/** 今日の作業に数える物。人間の担当で、Todo か Doing。他者待ち・AIの報告待ちは、人間が手を動かす物でないので外す */
function workable(t: WorkTask): boolean {
  return (t.status === "todo" || t.status === "doing") && t.assigneeType !== "ai" && !isWaitingOn(t) && !t.talk && !(t.status === "doing" && t.reportedAt);
}

/**
 * 今日の予定の順に並べる(見本の決まり): 時刻のある物(時刻の順)→ 予定日の物(古い順)→ 締切の物(近い順)。
 * 同じ段の中は、優先度 → 番号。期間の物(#737)は予定日の段に入れない。予定日は始まりの日なので、終わりの日に締切の段に入る
 */
export function todayOrder<T extends WorkTask>(tasks: T[], today: string): T[] {
  const tier = (t: T): [number, string] | null => {
    if (t.timeBlockStart?.startsWith(today)) return [0, t.timeBlockStart];
    if (t.scheduledDate && t.scheduledDate <= today && !hasSpan(t)) return [1, t.scheduledDate];
    if (t.dueDate && t.dueDate <= today) return [2, t.dueDate];
    return null;
  };
  return tasks
    .map((t) => ({ t, k: tier(t) }))
    .filter((x): x is { t: T; k: [number, string] } => !!x.k)
    .sort((a, b) => a.k[0] - b.k[0] || a.k[1].localeCompare(b.k[1]) || (a.t.priority ?? 9) - (b.t.priority ?? 9) || (a.t.seq ?? 0) - (b.t.seq ?? 0))
    .map((x) => x.t);
}

/**
 * 「今日の次のタスクへ」で開く物。今のタスクを今日の順に置いた時の、後ろの最初の物。
 * 今のタスクが今日の物でない・最後の時は、今日の物の先頭から探す。今日の物が無ければ null
 */
export function nextWorkTask<T extends WorkTask>(tasks: T[], today: string, currentId: string): T | null {
  const current = tasks.find((t) => t.id === currentId);
  // 今のタスクは、済みにした後でも、順の中の位置を使う
  const ordered = todayOrder(
    tasks.filter((t) => t.id === currentId || workable(t)),
    today
  );
  const others = ordered.filter((t) => t.id !== currentId);
  if (!others.length) return null;
  const at = current ? ordered.findIndex((t) => t.id === currentId) : -1;
  if (at >= 0) {
    const after = ordered.slice(at + 1).find((t) => t.id !== currentId);
    if (after) return after;
  }
  return others[0];
}

/** 作業モードの URL。番号の無いタスク(古い物)は ID で開く */
export const workHref = (t: { id: string; seq: number | null }) => `/work/${t.seq ?? t.id}`;

/** 作業モードから戻る先を、そのタブに覚える鍵 */
export const WORK_BACK_KEY = "todo:work:back";

/** 作業モードから戻った先で、開き直すタスクを伝える鍵(TaskModalHost が読んで消す) */
export const WORK_REOPEN_KEY = "todo:work:reopen";

/**
 * タイムラインの「空きに詰める」(#346)。選んだ範囲の空き時間に、候補を見積もりの長さで並べた下書きを作る。
 * 仕事・睡眠・食事は登録しない。空いている時間を一番よく知っているのはその時の本人なので、範囲はその場で選ぶ
 */

/** 並べるのに使う項目(画面の ApiTask の一部) */
export interface FillTask {
  id: string;
  status: string;
  dueDate: string | null;
  scheduledDate: string | null;
  priority: number | null;
  estimateMin: number | null;
  timeBlockStart: string | null;
  timeBlockEnd: string | null;
  assigneeType: string;
  waitingFor: string | null;
  /** 完了した後のやり取り(#1816)の途中 */
  talk?: unknown;
}

export interface FillSlot<T extends FillTask = FillTask> {
  task: T;
  startMin: number;
  endMin: number;
}

/** 締切がこの日数以内(過ぎた物を含む)なら「締切の近い物」として先に並べる */
export const NEAR_DUE_DAYS = 3;
/** 見積もりの無い物の長さ */
export const FILL_DEFAULT_MIN = 60;
/** 置く時刻の刻み(タイムラインの SNAP_MIN と同じ) */
export const FILL_SNAP_MIN = 15;

const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T00:00:00`);
  d.setDate(d.getDate() + n);
  return d.toLocaleDateString("sv-SE");
};
const minutesOf = (local: string) => Number(local.slice(11, 13)) * 60 + Number(local.slice(14, 16));

/**
 * その日に詰めてよい候補か。
 * - 自分で手を動かす Todo と作業中だけ(Inbox・Backlog・判断待ち・他者待ち・完了は詰めない。AI担当は AI がやる)
 * - 別の日に予定や時刻がある物は動かさない。過ぎた日の物(やり残し)は詰める
 * - 先の日に作業中を置くと作業中が解ける(#275)ので、先の日には作業中を詰めない
 */
export function fillable(t: FillTask, date: string, today: string): boolean {
  if (t.assigneeType === "ai" || t.talk) return false;
  if (t.status === "doing") {
    if (date > today) return false;
  } else if (t.status !== "todo" || t.waitingFor) {
    return false;
  }
  const blockDay = t.timeBlockStart?.slice(0, 10);
  if (blockDay && (blockDay === date || blockDay >= today)) return false;
  if (t.scheduledDate && t.scheduledDate !== date && t.scheduledDate >= today) return false;
  return true;
}

/**
 * 並べる順: 締切の近い物(締切順) → その日の予定 → 作業中 → そのほか。同じ段の中は優先度 → 締切の順。
 * 今日を組む時は、過ぎた日の予定(やり残し)もその日の予定に数える
 */
export function fillRank(t: FillTask, date: string, today: string): number {
  if (t.dueDate && t.dueDate <= addDays(date, NEAR_DUE_DAYS)) return 0;
  if (t.scheduledDate === date || (date === today && !!t.scheduledDate && t.scheduledDate < date)) return 1;
  if (t.status === "doing") return 2;
  return 3;
}

export function fillOrder<T extends FillTask>(tasks: T[], date: string, today: string): T[] {
  const due = (t: FillTask) => t.dueDate ?? "9999-12-31";
  return tasks
    .map((t, i) => ({ t, i, rank: fillRank(t, date, today) }))
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        (a.rank === 0 ? due(a.t).localeCompare(due(b.t)) : 0) ||
        (a.t.priority ?? 9) - (b.t.priority ?? 9) ||
        due(a.t).localeCompare(due(b.t)) ||
        a.i - b.i
    )
    .map(({ t }) => t);
}

/** その日に置いてある予定の時間(分)。終わりの無い物は既定の長さで数える */
export function busyOf(tasks: FillTask[], date: string): [number, number][] {
  return tasks
    .filter((t) => t.timeBlockStart?.startsWith(date))
    .map((t) => {
      const s = minutesOf(t.timeBlockStart!);
      const e = t.timeBlockEnd?.startsWith(date) ? minutesOf(t.timeBlockEnd) : s + FILL_DEFAULT_MIN;
      return [s, Math.max(e, s)] as [number, number];
    });
}

/**
 * 範囲 [fromMin, toMin) の空きに、候補を順に置く。各候補は入る一番早い空きに置き(始まりは15分刻みに切り上げる)、
 * 入らない長さの物は飛ばして次の候補を試す。置いてある予定(busy)とは重ねない
 */
export function planFill<T extends FillTask>(
  candidates: T[],
  busy: [number, number][],
  fromMin: number,
  toMin: number
): FillSlot<T>[] {
  const end = Math.min(toMin, 24 * 60);
  if (end <= fromMin) return [];
  // 空き = 範囲から置いてある予定を引いた残り
  let gaps: [number, number][] = [[fromMin, end]];
  for (const [bs, be] of busy) {
    gaps = gaps.flatMap(([gs, ge]): [number, number][] =>
      be <= gs || bs >= ge ? [[gs, ge]] : [[gs, Math.min(bs, ge)], [Math.max(be, gs), ge]].filter(([s, e]) => e > s) as [number, number][]
    );
  }
  const snapUp = (m: number) => Math.ceil(m / FILL_SNAP_MIN) * FILL_SNAP_MIN;
  const out: FillSlot<T>[] = [];
  for (const task of candidates) {
    const dur = task.estimateMin && task.estimateMin > 0 ? task.estimateMin : FILL_DEFAULT_MIN;
    const idx = gaps.findIndex(([gs, ge]) => snapUp(gs) + dur <= ge);
    if (idx < 0) continue;
    const [gs, ge] = gaps[idx];
    const start = snapUp(gs);
    out.push({ task, startMin: start, endMin: start + dur });
    // 置いた所より前の端切れ(15分未満)は捨て、後ろを空きに残す
    gaps.splice(idx, 1, ...(start + dur < ge ? [[start + dur, ge] as [number, number]] : []));
  }
  return out.sort((a, b) => a.startMin - b.startMin);
}

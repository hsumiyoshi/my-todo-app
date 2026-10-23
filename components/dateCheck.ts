import type { ApiTask } from "./types";

/**
 * 日付の点検(#331)。予定日(やる日)と締切のどちらが抜けているかで、ホライズンを絞る。
 * 一番困るのは「締切だけ」。ホライズンは締切の日の欄に並べるので、やる日を決めていないことが見えない
 */
export type DateGap = "dueOnly" | "schedOnly" | "none";

export const DATE_GAPS: DateGap[] = ["dueOnly", "schedOnly", "none"];

export const GAP_LABELS: Record<DateGap, string> = {
  dueOnly: "締切だけ",
  schedOnly: "予定だけ",
  none: "どちらも無い",
};

export const GAP_HINTS: Record<DateGap, string> = {
  dueOnly: "締切はあるが、やる日(予定日)を決めていない",
  schedOnly: "やる日(予定日)はあるが、締切は無い",
  none: "予定日も締切も無い(Backlog は数えない)",
};

/** 絞っている間、一覧の上に出す一言 */
export const GAP_NOTES: Record<DateGap, string> = {
  dueOnly: "締切はあるが、やる日を決めていない物だけを出しています。行の「やる日」から決められます。",
  schedOnly: "やる日はあるが、締切の無い物だけを出しています。",
  none: "予定日も締切も無い物だけを出しています。行の「やる日」から決められます。",
};

/**
 * どの抜けか。両方ある物は null。
 * - Inbox はまだ振り分けていないので数えない(要対応の Inbox で片付ける)
 * - AI担当は数えない(日付は頼む人が決める物ではない)
 * - 日付の無い Backlog は、ホライズンに出ないので数えない
 */
export function gapOf(t: Pick<ApiTask, "status" | "assigneeType" | "scheduledDate" | "dueDate">): DateGap | null {
  if (t.status === "inbox" || t.status === "done" || t.status === "archived" || t.assigneeType === "ai") return null;
  if (t.dueDate && !t.scheduledDate) return "dueOnly";
  if (t.scheduledDate && !t.dueDate) return "schedOnly";
  if (!t.scheduledDate && !t.dueDate) return t.status === "backlog" ? null : "none";
  return null;
}

/** 抜けごとの件数 */
export function countGaps(tasks: Pick<ApiTask, "status" | "assigneeType" | "scheduledDate" | "dueDate">[]): Record<DateGap, number> {
  const counts: Record<DateGap, number> = { dueOnly: 0, schedOnly: 0, none: 0 };
  for (const t of tasks) {
    const g = gapOf(t);
    if (g) counts[g]++;
  }
  return counts;
}

/** やる日の候補(今日・明日・今週末)。締切より後の日は選ばせない */
export function doDateChoices(today: string, tomorrow: string, weekEnd: string, dueDate: string | null): { label: string; date: string; ok: boolean }[] {
  const seen = new Set<string>();
  return [
    { label: "今日", date: today },
    { label: "明日", date: tomorrow },
    { label: "今週末", date: weekEnd },
  ]
    .filter((c) => (seen.has(c.date) ? false : (seen.add(c.date), true)))
    .map((c) => ({ ...c, ok: !dueDate || c.date <= dueDate }));
}

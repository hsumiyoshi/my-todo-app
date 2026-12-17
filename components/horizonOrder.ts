import { doDate } from "@/lib/turnRank";
import { isReportPending } from "@/lib/transitions";
import type { ApiTask } from "./types";

/**
 * ホライズン(ホーム)の欄の中の並び(#1383)。
 * 人間は、優先度を「その日の優先度」として毎日手で付け直す。なので欄の中は、まず優先度の順に並べる。
 * 同じ優先度の中は、次の順で並べる。
 * - 今日・明日の欄: その日に時刻(時間枠)がある物を、開始の早い順に先に
 * - 人間の担当の行を先、AI の担当の行を後(人間がその場で動かせる行を上に)
 * - 日付なしの欄: Inbox(まだ決めていない物)を後ろに。その中は作った古い順(放置された物を沈めない)
 * - 進行中の欄(#1514): 報告待ち(人間の番)を先に。その中は、動いた新しい順(手を付けている物を上に)
 * - ほかの欄: やる日の早い順 → 作った古い順
 * 前(#1383 より前)は「AI を後ろ → やる日 → 優先度」で、今日・明日は時刻のある物を優先度より先に出していた
 */
export type HorizonGroupKey = "overdue" | "today" | "span" | "tomorrow" | "progress" | "anytime" | "week" | "nextweek" | "later" | "waiting";

/**
 * 予定日も期限も無い物の欄(#1514)。作業中(報告待ちも、状態は作業中のまま。#459)は「進行中」、ほかは「日付なし」。
 * 人間は、AI とやり取りして進んでいる物も、今日やるの旗を付ける候補として見たいと頼んだ。
 * 前は「日付なし」に、Inbox や手の付いていない物と混ざって出ていた。待ちの物は、今までどおり「待ち」に出す(呼ぶ側で先に分ける)
 */
export const undatedGroup = (t: Pick<ApiTask, "status">): "progress" | "anytime" => (t.status === "doing" ? "progress" : "anytime");

/** 優先度の順の値。P0 が先、優先度なしは最後 */
const prio = (t: Pick<ApiTask, "priority">): number => (t.priority === null || t.priority === undefined ? 9 : t.priority);
const aiLast = (a: ApiTask, b: ApiTask) => Number(a.assigneeType === "ai") - Number(b.assigneeType === "ai");
const inboxLast = (a: ApiTask, b: ApiTask) => Number(a.status === "inbox") - Number(b.status === "inbox");
const byDoDate = (a: ApiTask, b: ApiTask) => (doDate(a) ?? "9999").localeCompare(doDate(b) ?? "9999");
const byCreated = (a: ApiTask, b: ApiTask) => a.createdAt.localeCompare(b.createdAt);
const reportFirst = (a: ApiTask, b: ApiTask) => Number(!isReportPending(a)) - Number(!isReportPending(b));
const byMovedNew = (a: ApiTask, b: ApiTask) => b.updatedAt.localeCompare(a.updatedAt);

/** その日に時刻がある物の開始(無ければ null) */
const timeOn = (t: ApiTask, day: string): string | null => (t.timeBlockStart?.startsWith(day) ? t.timeBlockStart : null);

/** 時刻のある物を先に、開始の早い順。どちらも無ければ 0 */
function byTime(a: ApiTask, b: ApiTask, day: string): number {
  const ta = timeOn(a, day);
  const tb = timeOn(b, day);
  if (ta && tb) return ta.localeCompare(tb);
  return Number(!ta) - Number(!tb);
}

/**
 * 欄の中を並べた新しい配列を返す(元の配列は変えない)。
 * day は、今日・明日の欄でその日の時刻を見るための日付(YYYY-MM-DD)。ほかの欄では使わない
 */
export function sortHorizonGroup(key: HorizonGroupKey, tasks: ApiTask[], day?: string): ApiTask[] {
  const list = [...tasks];
  if ((key === "today" || key === "tomorrow") && day) {
    return list.sort((a, b) => prio(a) - prio(b) || byTime(a, b, day) || aiLast(a, b) || byDoDate(a, b) || byCreated(a, b));
  }
  if (key === "anytime") {
    return list.sort((a, b) => prio(a) - prio(b) || aiLast(a, b) || inboxLast(a, b) || byCreated(a, b));
  }
  if (key === "progress") {
    return list.sort((a, b) => prio(a) - prio(b) || reportFirst(a, b) || byMovedNew(a, b) || byCreated(a, b));
  }
  return list.sort((a, b) => prio(a) - prio(b) || aiLast(a, b) || byDoDate(a, b) || byCreated(a, b));
}

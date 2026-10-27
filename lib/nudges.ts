import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { listTasks, todayStr, type Task } from "./tasks";
import { startOverdue, startPicks } from "./dailyStart";

/**
 * ホームの「今日の始め」のカードに出す数と、運用の点検(#359)。
 * 片付ける物の数(締切超過・今日の候補・Inbox)と、使い方が崩れた兆し(週次レビューの間が空いた・書き出しが減った)を返す
 */

/** 週次レビューの間がこれ以上空いたら知らせる */
export const WEEKLY_GAP_DAYS = 8;
/** Inbox がこれより古いと「古い」と数える */
const INBOX_OLD_DAYS = 7;
/** 書き出しの減りを見るのは、いつもの数がこれ以上ある時だけ(少ない週の上下は、減りではない) */
const CAPTURE_MIN_USUAL = 3;

export interface Nudges {
  today: string;
  overdue: number;
  picks: number;
  inbox: number;
  /** 7日より古い Inbox */
  inboxOld: number;
  /** 週次レビューを最後に開いてからの日数。WEEKLY_GAP_DAYS より短い時・記録がまだ足りない時は null */
  weeklyGap: { days: number | null } | null;
  /** 人間の書き出し(起票)が、前の4週の平均の半分を下回った時だけ */
  captureDrop: { week: number; usual: number } | null;
  /** 今日より前に最後にアプリを開いた日からの日数(記録が無ければ null) */
  lastSeenDaysAgo: number | null;
}

const localDate = (iso: string) => new Date(iso).toLocaleDateString("sv-SE");
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400_000);

/** 週次レビューの間。記録(page_views)の始まりから WEEKLY_GAP_DAYS 日たつまでは、開いていなくても知らせない */
export function weeklyGap(now = new Date()): Nudges["weeklyGap"] {
  const db = getDb();
  const today = localDate(now.toISOString());
  const last = db.get<{ at: string | null }>(sql`SELECT MAX(at) AS at FROM page_views WHERE kind = 'view' AND path LIKE '/weekly%'`)?.at;
  if (last) {
    const days = daysBetween(localDate(last), today);
    return days >= WEEKLY_GAP_DAYS ? { days } : null;
  }
  const first = db.get<{ at: string | null }>(sql`SELECT MIN(at) AS at FROM page_views`)?.at;
  if (!first || daysBetween(localDate(first), today) < WEEKLY_GAP_DAYS) return null;
  return { days: null };
}

/** 書き出しの減り。直近7日の人間の起票を、その前の28日の週平均と比べる */
export function captureDrop(now = new Date()): Nudges["captureDrop"] {
  const db = getDb();
  const weekAgo = new Date(now.getTime() - 7 * 86400_000).toISOString();
  const fiveWeeksAgo = new Date(now.getTime() - 35 * 86400_000).toISOString();
  const count = (from: string, to: string) =>
    db.get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM tasks WHERE created_by = 'human' AND created_at >= ${from} AND created_at < ${to}`)!.n;
  const week = count(weekAgo, now.toISOString());
  const usual = count(fiveWeeksAgo, weekAgo) / 4;
  return usual >= CAPTURE_MIN_USUAL && week < usual / 2 ? { week, usual: Math.round(usual) } : null;
}

/** 今日より前に最後に開いた日からの日数 */
export function lastSeenDaysAgo(now = new Date()): number | null {
  const today = localDate(now.toISOString());
  const start = new Date(`${today}T00:00:00`).toISOString();
  const last = getDb().get<{ at: string | null }>(sql`SELECT MAX(at) AS at FROM page_views WHERE at < ${start}`)?.at;
  return last ? daysBetween(localDate(last), today) : null;
}

export function computeNudges(now = new Date()): Nudges {
  const today = todayStr();
  const open: Task[] = listTasks({ statuses: ["inbox", "backlog", "todo", "doing"] });
  const inbox = open.filter((t) => t.status === "inbox");
  const oldBefore = new Date(now.getTime() - INBOX_OLD_DAYS * 86400_000).toISOString();
  return {
    today,
    overdue: startOverdue(open, today).length,
    picks: startPicks(open, today).length,
    inbox: inbox.length,
    inboxOld: inbox.filter((t) => t.createdAt < oldBefore).length,
    weeklyGap: weeklyGap(now),
    captureDrop: captureDrop(now),
    lastSeenDaysAgo: lastSeenDaysAgo(now),
  };
}

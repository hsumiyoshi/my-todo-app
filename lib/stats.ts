import { desc, eq, inArray, notInArray } from "drizzle-orm";
import { getDb } from "./db";
import { activityLog, OPEN_STATUSES, tasks } from "./schema";
import { todayStr } from "./tasks";

/** ISO datetime(UTC) をサーバーローカルの YYYY-MM-DD に変換 */
function localDate(iso: string): string {
  return new Date(iso).toLocaleDateString("sv-SE");
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00`);
  d.setDate(d.getDate() + days);
  return d.toLocaleDateString("sv-SE");
}

function isAi(actor: string): boolean {
  return actor.startsWith("ai:");
}

export interface DailyCompletion {
  date: string;
  human: number;
  ai: number;
}

export interface Stats {
  today: string;
  kpis: {
    completedThisWeek: number;
    completedPrevWeek: number;
    openCount: number;
    inboxCount: number;
    inboxAvgDays: number | null;
    aiShare30d: number | null; // 直近30日の完了に占める AI の割合(0-1)。完了ゼロなら null
  };
  daily: DailyCompletion[]; // 直近28日
  scatter: { id: string; title: string; estimateMin: number; actualMin: number }[];
  tags: { tag: string; count: number }[]; // 直近30日の完了数
  statuses: { status: string; count: number }[]; // 現在のオープンタスク内訳
}

/**
 * 完了イベント(status_change → done)をタスクごとに最後の1件へ集約する。
 * 完了→戻す→再完了のケースは最後の完了のみ数える。
 */
function completionEvents(): { taskId: string; actor: string; date: string }[] {
  const rows = getDb()
    .select()
    .from(activityLog)
    .where(eq(activityLog.action, "status_change"))
    .orderBy(desc(activityLog.createdAt))
    .all();

  const latest = new Map<string, { taskId: string; actor: string; date: string }>();
  for (const row of rows) {
    if (latest.has(row.taskId)) continue;
    try {
      const detail = row.detail ? JSON.parse(row.detail) : {};
      if (detail.to === "done") {
        latest.set(row.taskId, {
          taskId: row.taskId,
          actor: row.actor,
          date: localDate(row.createdAt),
        });
      } else {
        // 最後の遷移が done 以外 = 現在完了ではない
        latest.set(row.taskId, { taskId: row.taskId, actor: "", date: "" });
      }
    } catch {
      // detail が壊れていても統計全体は落とさない
    }
  }
  return [...latest.values()].filter((e) => e.date !== "");
}

export function computeStats(): Stats {
  const db = getDb();
  const today = todayStr();
  const completions = completionEvents();

  // 完了数の推移(28日)
  const dailyMap = new Map<string, DailyCompletion>();
  for (let i = 27; i >= 0; i--) {
    const date = addDays(today, -i);
    dailyMap.set(date, { date, human: 0, ai: 0 });
  }
  for (const event of completions) {
    const entry = dailyMap.get(event.date);
    if (!entry) continue;
    if (isAi(event.actor)) entry.ai += 1;
    else entry.human += 1;
  }

  // KPI: 今週(直近7日) / 前週(その前7日)
  const weekStart = addDays(today, -6);
  const prevWeekStart = addDays(today, -13);
  let completedThisWeek = 0;
  let completedPrevWeek = 0;
  const cutoff30d = addDays(today, -29);
  let done30d = 0;
  let aiDone30d = 0;
  for (const event of completions) {
    if (event.date >= weekStart && event.date <= today) completedThisWeek++;
    else if (event.date >= prevWeekStart && event.date < weekStart) completedPrevWeek++;
    if (event.date >= cutoff30d) {
      done30d++;
      if (isAi(event.actor)) aiDone30d++;
    }
  }

  // オープンタスクの内訳とインボックス滞留
  const openRows = db.select().from(tasks).where(inArray(tasks.status, OPEN_STATUSES)).all();
  const statusCounts = new Map<string, number>();
  for (const status of OPEN_STATUSES) statusCounts.set(status, 0);
  let inboxCount = 0;
  let inboxAgeSum = 0;
  const nowMs = Date.now();
  for (const row of openRows) {
    statusCounts.set(row.status, (statusCounts.get(row.status) ?? 0) + 1);
    if (row.status === "inbox") {
      inboxCount++;
      inboxAgeSum += (nowMs - new Date(row.createdAt).getTime()) / 86400000;
    }
  }

  // 見積 vs 実績(done で両方入力があるもの)
  const doneRows = db.select().from(tasks).where(eq(tasks.status, "done")).all();
  const scatter = doneRows
    .filter((row) => row.estimateMin !== null && row.actualMin !== null)
    .map((row) => ({
      id: row.id,
      title: row.title,
      estimateMin: row.estimateMin!,
      actualMin: row.actualMin!,
    }));

  // タグ別の完了数(30日)
  const completedIds = new Set(
    completions.filter((e) => e.date >= cutoff30d).map((e) => e.taskId)
  );
  const tagCounts = new Map<string, number>();
  const allRows = db.select().from(tasks).where(notInArray(tasks.status, ["archived"])).all();
  for (const row of allRows) {
    if (!completedIds.has(row.id)) continue;
    try {
      const rowTags: string[] = row.tags ? JSON.parse(row.tags) : [];
      for (const tag of rowTags) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
    } catch {
      // 壊れた tags は無視
    }
  }

  return {
    today,
    kpis: {
      completedThisWeek,
      completedPrevWeek,
      openCount: openRows.length,
      inboxCount,
      inboxAvgDays: inboxCount > 0 ? inboxAgeSum / inboxCount : null,
      aiShare30d: done30d > 0 ? aiDone30d / done30d : null,
    },
    daily: [...dailyMap.values()],
    scatter,
    tags: [...tagCounts.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 8),
    statuses: OPEN_STATUSES.map((status) => ({
      status,
      count: statusCounts.get(status) ?? 0,
    })),
  };
}

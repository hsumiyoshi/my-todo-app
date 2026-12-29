import { and, eq, gte, inArray, isNotNull, isNull, like, notInArray, or } from "drizzle-orm";
import { getDb } from "./db";
import { activityLog, OPEN_STATUSES, questions, tasks } from "./schema";
import { listUnreviewed, todayStr } from "./tasks";
import { CLOSED_TASK_STATUSES } from "./questions";
import { pushCounts, type PushCounts } from "./pushQueue";
import { replyStats, type ReplyStats } from "./replyStats";
import { readTalk } from "./talk";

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
    /** 人間が選ぶ前のAIの報告(AI完了・未確認) */
    unreviewedCount: number;
    /** 直近30日の報告への判断: 完了にする/続けて依頼する */
    reviewApproved30d: number;
    reviewRejected30d: number;
    /** そのまま完了にした割合(完了にする / 完了にする+続けて依頼する)。判断ゼロなら null */
    reviewPassRate30d: number | null;
    /** 直近30日の自動承認(#268 より前の日課・相談・調査・取り込み)。承認数とは別に数える */
    reviewAuto30d: number;
    /** 直近30日に「取り下げる」を選んだ報告。承認数とは別に数える */
    reviewWithdrawn30d: number;
    /** 直近30日に「自分で続ける」を選んだ報告(#279)。承認数とは別に数える */
    reviewTakenOver30d: number;
    /** 直近30日の、報告から判断までの平均時間(時間)。ゼロ件なら null */
    reviewAvgHours30d: number | null;
    /** 未回答の質問数 */
    openQuestions: number;
    /** 直近30日に回答された質問の平均応答時間(時間)。ゼロ件なら null */
    questionAvgResponseHours: number | null;
    /** 直近7日の通知の数(#646)。質問・報告・返信の出来事と、端末へ送った数・止めた数。中身は入らない */
    push7d: PushCounts;
  };
  /** AI の報告・質問に、人間がどう返したか(#1625)。選択肢を付ける前と後を比べる */
  replies: ReplyStats;
  daily: DailyCompletion[]; // 直近28日
  tags: { tag: string; count: number }[]; // 直近30日の完了数
  statuses: { status: string; count: number }[]; // 現在のオープンタスク内訳
}

/**
 * 完了イベント。activity_logではなくtasksのcompletedAt/completedByを使う
 * (status:done直作成など、遷移ログの無い完了も正しく数えるため)
 */
function completionEvents(): { taskId: string; actor: string; date: string }[] {
  return getDb()
    .select()
    .from(tasks)
    .where(or(and(eq(tasks.status, "done"), isNotNull(tasks.completedAt)), isNotNull(tasks.talk)))
    .all()
    .flatMap((row) => {
      // 完了した後のやり取りの途中(#1816)は、元の完了の記録で数える
      const done = row.status === "done" ? row : readTalk(row.talk);
      return done?.completedAt ? [{ taskId: row.id, actor: done.completedBy ?? row.updatedBy, date: localDate(done.completedAt) }] : [];
    });
}

/** includePrivate は、AI の報告への返し方(replies)に私用のタスクを入れるか。人間の画面だけが入れる */
export function computeStats(opts: { includePrivate?: boolean } = {}): Stats {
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

  // 検収の判断(30日): activity_log action=review の detail.result
  const cutoffIso = new Date(`${cutoff30d}T00:00:00`).toISOString();
  const reviewLogs = db
    .select()
    .from(activityLog)
    .where(and(eq(activityLog.action, "review"), gte(activityLog.createdAt, cutoffIso)))
    .all();
  let reviewApproved30d = 0;
  let reviewRejected30d = 0;
  let reviewAuto30d = 0;
  let reviewWithdrawn30d = 0;
  let reviewTakenOver30d = 0;
  // 報告→判断の待ち時間。判断の直前の報告(完了報告のコメント)から測る。
  // AIの報告は完了にしないので(#459)、完了の時刻では測れない。差し戻しのやり直しの報告も、その時の判断と組にする
  const reviewWaitHours: number[] = [];
  const reviewedIds = [...new Set(reviewLogs.map((l) => l.taskId))];
  const reportsById = new Map<string, string[]>();
  if (reviewedIds.length) {
    for (const r of db
      .select({ taskId: activityLog.taskId, at: activityLog.createdAt })
      .from(activityLog)
      .where(and(eq(activityLog.action, "comment"), inArray(activityLog.taskId, reviewedIds), like(activityLog.detail, '%"kind":"report"%')))
      .all()) {
      reportsById.set(r.taskId, [...(reportsById.get(r.taskId) ?? []), r.at]);
    }
  }
  for (const log of reviewLogs) {
    // 待ち時間は人間の判断(完了にする・続けて依頼する・取り下げる)だけで測る
    if (!/"result":"(approve|reject|withdraw|takeover)"/.test(log.detail ?? "") || /"talk":true/.test(log.detail ?? "")) continue;
    const reportAt = (reportsById.get(log.taskId) ?? []).filter((at) => at <= log.createdAt).sort().pop();
    if (reportAt) reviewWaitHours.push((new Date(log.createdAt).getTime() - new Date(reportAt).getTime()) / 3600000);
  }
  for (const log of reviewLogs) {
    try {
      const detail = JSON.parse(log.detail ?? "{}");
      // 繰り返しの差し戻しは元と次回分の両方に記録するので、引き継ぎ側は数えない
      // 完了した後のやり取りの答え(#1816)を閉じた物も、数えない
      if (detail.carriedFrom || detail.talk === true) continue;
      const result = detail.result;
      if (result === "approve") reviewApproved30d++;
      // 取り消しは、取り消した判断の数から引く(取り下げの取り消しは of=withdraw)
      else if (result === "undo") {
        if (detail.of === "withdraw") reviewWithdrawn30d--;
        else if (detail.of === "takeover") reviewTakenOver30d--;
        else reviewApproved30d--;
      } else if (result === "withdraw") reviewWithdrawn30d++;
      else if (result === "takeover") reviewTakenOver30d++;
      else if (result === "auto") reviewAuto30d++;
      else if (result === "reject") reviewRejected30d++;
    } catch {
      // 壊れたdetailは無視
    }
  }
  const reviewDecisions = reviewApproved30d + reviewRejected30d;

  // 質問の応答時間(30日に回答された分)
  const answered = db
    .select()
    .from(questions)
    .where(and(isNotNull(questions.answeredAt), gte(questions.answeredAt, cutoffIso)))
    .all();
  const responseHours = answered.map(
    (q) => (new Date(q.answeredAt!).getTime() - new Date(q.createdAt).getTime()) / 3600000
  );
  // 完了/アーカイブ済みタスクの質問は判断待ちに数えない(listOpenQuestionsと同じ基準)
  const openQuestionRows = db
    .select({ id: questions.id })
    .from(questions)
    .innerJoin(tasks, eq(questions.taskId, tasks.id))
    .where(and(isNull(questions.answeredAt), notInArray(tasks.status, CLOSED_TASK_STATUSES)))
    .all();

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
      unreviewedCount: listUnreviewed().length,
      reviewApproved30d,
      reviewRejected30d,
      reviewPassRate30d: reviewDecisions > 0 ? reviewApproved30d / reviewDecisions : null,
      reviewAuto30d,
      reviewWithdrawn30d,
      reviewTakenOver30d,
      reviewAvgHours30d:
        reviewWaitHours.length > 0
          ? reviewWaitHours.reduce((a, b) => a + b, 0) / reviewWaitHours.length
          : null,
      openQuestions: openQuestionRows.length,
      questionAvgResponseHours:
        responseHours.length > 0
          ? responseHours.reduce((a, b) => a + b, 0) / responseHours.length
          : null,
      push7d: pushCounts(7),
    },
    replies: replyStats({ includePrivate: opts.includePrivate === true }),
    daily: [...dailyMap.values()],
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

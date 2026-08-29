import { and, asc, eq, gte, inArray, isNull, like, notInArray, sql } from "drizzle-orm";
import { getDb } from "./db";
import { activityLog, notificationLog, tasks } from "./schema";
import { listUnreviewed, promoteScheduled, staleTasks, todayStr, toApi, type Task } from "./tasks";
import { listOpenQuestions } from "./questions";
import { familyCalConfigured, fetchFamilyEvents } from "./familycal";
import { pushEnabled, sendPushToAll } from "./push";

/** 通知ダイジェストを送り始める時刻(ローカル時刻)。深夜のプッシュを避ける */
const DIGEST_HOUR = 7;

function alreadySent(kind: string, sentOn: string): boolean {
  const row = getDb()
    .select({ id: notificationLog.id })
    .from(notificationLog)
    .where(and(eq(notificationLog.kind, kind), eq(notificationLog.sentOn, sentOn), isNull(notificationLog.taskId)))
    .get();
  return !!row;
}

function markSent(kind: string, sentOn: string): void {
  getDb()
    .insert(notificationLog)
    .values({ kind, taskId: null, sentOn, createdAt: new Date().toISOString() })
    .run();
}

function tasksDueOn(cmp: "<" | "=", date: string): Task[] {
  const cond =
    cmp === "<" ? sql`${tasks.dueDate} < ${date}` : sql`${tasks.dueDate} = ${date}`;
  return getDb()
    .select()
    .from(tasks)
    .where(and(notInArray(tasks.status, ["done", "archived"]), cond))
    .orderBy(asc(tasks.dueDate), asc(tasks.createdAt))
    .all()
    .map(toApi);
}

/** 今日(ローカル日付)自動浮上したタスク。深夜のcronで浮上→朝のダイジェストで通知、を成立させる */
function promotedToday(today: string): Task[] {
  const db = getDb();
  const sinceIso = new Date(`${today}T00:00:00`).toISOString();
  const logs = db
    .select({ taskId: activityLog.taskId })
    .from(activityLog)
    .where(
      and(
        eq(activityLog.actor, "system"),
        eq(activityLog.action, "status_change"),
        like(activityLog.detail, "%scheduled_date_reached%"),
        gte(activityLog.createdAt, sinceIso)
      )
    )
    .all();
  const ids = [...new Set(logs.map((l) => l.taskId))];
  if (ids.length === 0) return [];
  return db.select().from(tasks).where(inArray(tasks.id, ids)).all().map(toApi);
}

function titles(list: Task[], max = 4): string {
  const names = list.slice(0, max).map((t) => `#${t.seq} ${t.title}`);
  const rest = list.length - names.length;
  return names.join(" / ") + (rest > 0 ? ` ほか${rest}件` : "");
}

export interface ReminderJobResult {
  promoted: number;
  digestSent: boolean;
  pushDelivered: number;
}

/**
 * リマインダージョブ(cronから毎時実行 + アプリ利用時にも便乗実行される想定):
 * 1. 予定日が来たBacklogタスクをTodoへ浮上
 * 2. 朝以降の最初の実行で、その日のダイジェストを1回だけプッシュ通知
 *    (浮上したタスク / 期限超過 / 今日期限 / 明日期限)
 */
export async function runReminderJob(): Promise<ReminderJobResult> {
  const promoted = promoteScheduled();

  const today = todayStr();
  const hour = new Date().getHours();
  let digestSent = false;
  let pushDelivered = 0;

  if (pushEnabled() && hour >= DIGEST_HOUR && !alreadySent("daily_digest", today)) {
    const d = new Date(`${today}T00:00:00`);
    d.setDate(d.getDate() + 1);
    const tomorrow = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

    const surfaced = promotedToday(today);
    // AI停滞は専用行で通知するので、期限系の行からは除外して二重に騒がない
    const aiStale = staleTasks().filter(
      (s) => s.kind === "ai_unstarted" || s.kind === "claim_expired" || s.kind === "ai_backlog"
    );
    const aiStaleIds = new Set(aiStale.map((s) => s.task.id));
    const overdue = tasksDueOn("<", today).filter((t) => !aiStaleIds.has(t.id));
    const dueToday = tasksDueOn("=", today).filter((t) => !aiStaleIds.has(t.id));
    const dueTomorrow = tasksDueOn("=", tomorrow).filter((t) => !aiStaleIds.has(t.id));
    const lines: string[] = [];
    if (overdue.length) lines.push(`⚠ 期限超過 ${overdue.length}件: ${titles(overdue)}`);
    if (dueToday.length) lines.push(`今日期限 ${dueToday.length}件: ${titles(dueToday)}`);
    if (dueTomorrow.length) lines.push(`明日期限 ${dueTomorrow.length}件: ${titles(dueTomorrow)}`);
    if (surfaced.length) lines.push(`⏫ 予定日到来でTodoへ ${surfaced.length}件: ${titles(surfaced)}`);

    // 人間の判断・検収がボトルネックにならないよう、待たせている物を毎朝突きつける
    const openQuestions = listOpenQuestions();
    if (openQuestions.length) {
      const sample = openQuestions
        .slice(0, 2)
        .map((q) => `#${q.taskSeq} ${q.text.slice(0, 30)}`)
        .join(" / ");
      lines.push(`❓ 未回答の質問 ${openQuestions.length}件: ${sample}`);
    }
    const unreviewed = listUnreviewed();
    if (unreviewed.length) lines.push(`🔍 検収待ち ${unreviewed.length}件: ${titles(unreviewed, 2)}`);
    if (aiStale.length)
      lines.push(`🤖 AI委任で止まっている ${aiStale.length}件: ${titles(aiStale.map((s) => s.task))}`);

    // 家族カレンダー(設定時のみ): 今日の予定を朝の1通に同梱
    if (familyCalConfigured()) {
      try {
        const { events } = await fetchFamilyEvents(1);
        const todays = events.filter(
          (e) => new Date(e.start).toLocaleDateString("sv-SE") === today
        );
        if (todays.length) {
          const names = todays
            .slice(0, 3)
            .map((e) => {
              const d = new Date(e.start);
              return e.allDay
                ? e.title
                : `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")} ${e.title}`;
            })
            .join(" / ");
          lines.push(`👨‍👩‍👧 今日の家族予定 ${todays.length}件: ${names}`);
        }
      } catch (err) {
        console.error("digest: family calendar failed:", err);
      }
    }

    const isMonday = new Date(`${today}T00:00:00`).getDay() === 1;
    if (isMonday) lines.push("📋 月曜: 週次レビューで棚卸しを");

    if (lines.length > 0) {
      pushDelivered = await sendPushToAll({
        title: "今日のリマインド",
        body: lines.join("\n"),
        url: isMonday ? "/weekly" : "/",
        tag: "daily-digest",
      });
      digestSent = true;
    }
    // 対象ゼロの日も「送信済み」にして、毎時の再計算を打ち切る
    markSent("daily_digest", today);
  }

  return { promoted: promoted.length, digestSent, pushDelivered };
}

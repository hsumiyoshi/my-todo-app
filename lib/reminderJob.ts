import { and, asc, eq, gte, inArray, isNull, like, notInArray, sql } from "drizzle-orm";
import { compactIfSparse, getDb } from "./db";
import { activityLog, notificationLog, tasks } from "./schema";
import { listUnreviewed, promoteScheduled, releaseStaleAssignments, STALE_BUNDLE, staleTasks, todayStr, toApi, type Task } from "./tasks";
import { listOpenQuestions } from "./questions";
import { pushEnabled, sendPushToAll } from "./push";
import { flushDuePushes, prunePushLog } from "./pushQueue";
import { nightHold } from "./night";
import { purgeCapturePhotos } from "./attachments";
import { purgeFiles } from "./files";
import { purgeChatFiles } from "./chat/files";
import { purgeChatImages } from "./chat/images";
import { markNotified } from "./suggest/store";
import { suggestionNotice } from "./suggest/timing";
import { backupStaleLine } from "./backupWatch";
import { omiSyncStaleLine, syncOmi, type SyncResult } from "./voice/omiApi";
import { kickHourly } from "./clone/run";
import { runChiefHourly } from "./chief/hourly";
import { raiseDailyMarks } from "./dailyMark";
import { raiseNextDay } from "./nextDay";
import { stallDigestLine } from "./chief/stallReport";
import { postGrowthLines } from "./clone/growth";
import { favorHourly } from "./favor/soon";
import { leadSoon } from "./chat/leadSoon";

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
    // 報告待ち(#459)は「選ぶ報告」の行に出すので、締切の行には重ねない(開いた置き場で報告の印があるのは報告待ちだけ)
    .where(and(notInArray(tasks.status, ["done", "archived"]), isNull(tasks.reportedAt), cond))
    .orderBy(asc(tasks.dueDate), asc(tasks.createdAt))
    .all()
    .map(toApi);
}

/**
 * 直近24時間に共有プールへ戻したAI委任(名指しのAIが来なかった・作業が止まった)。
 * 戻した時点で停滞ではなくなるので、記録から拾わないと人間が気づけない
 */
export function releasedRecently(now = Date.now()): Task[] {
  const db = getDb();
  const since = new Date(now - 24 * 3600_000).toISOString();
  const ids = [
    ...new Set(
      db
        .select({ taskId: activityLog.taskId })
        .from(activityLog)
        .where(and(eq(activityLog.action, "release"), gte(activityLog.createdAt, since)))
        .all()
        .map((l) => l.taskId)
    ),
  ];
  if (ids.length === 0) return [];
  // 人間担当は占有だけ外した物なので数えない(担当も状態も変えていない)
  return db
    .select()
    .from(tasks)
    // 戻した後に誰かが拾って完了・報告した物は数えない(報告待ち。#459)
    .where(
      and(inArray(tasks.id, ids), eq(tasks.assigneeType, "ai"), notInArray(tasks.status, ["done", "archived"]), isNull(tasks.reportedAt))
    )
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
  /** Omi の開発者API からの取り込み(#1131 の B)。鍵が無ければ skipped: "nokey" */
  omi?: SyncResult;
  digestSent: boolean;
  /** AIのおすすめ(#401)を知らせたか */
  suggestSent: boolean;
  pushDelivered: number;
  /** 空きを詰めた時の前後の大きさ(バイト。#457) */
  compacted?: { before: number; after: number };
}

/**
 * リマインダージョブ(cronから毎時実行 + アプリ利用時にも便乗実行される想定):
 * 1. 予定日が来たBacklogタスクをTodoへ浮上
 * 2. 朝以降の最初の実行で、その日のダイジェストを1回だけプッシュ通知
 *    (浮上したタスク / 期限超過 / 今日期限 / 明日期限)
 * 3. AIのおすすめ(#401)があれば、いつもアプリを開く時刻に1回だけプッシュ通知
 */
export async function runReminderJob(): Promise<ReminderJobResult> {
  const promoted = promoteScheduled();
  // 前の晩に選んだタスクに、今日やるの旗を立てる(#1834)。毎日の物より先にする(どちらにも当たる物は、人間が選んだ物になる)
  raiseNextDay();
  // 毎日の物に、今日やるの旗を立てる(#1783)
  raiseDailyMarks();
  releaseStaleAssignments();
  // 取り込みと作ったタスクが片付いて30日たった写真を消す(#239)
  purgeCapturePhotos();
  // 片付いて30日たったタスクの、添えたファイルを消す(#1794)
  purgeFiles();
  // 受付のチャットの写真は、話を閉じて30日たったら消す(#1177。タスクに写した写真は、上の決まりで残る)
  purgeChatImages();
  // 秘書の窓に添えたファイルも、同じ決まりで消す(#1794)
  purgeChatFiles();
  // 消した写真などの空きが溜まっていれば、ファイルを詰める(#457)
  const compacted = compactIfSparse();
  // Omi の開発者API から、届いていない会話と全文を取り込む(#1131 の B)。失敗しても、ほかの仕事は続ける
  const omi = await syncOmi().catch(() => undefined);

  // 頼み事(#1826)。眠っていた間に残った物を整え、印の中身を聞き、古い物を消す。Claude を待つので、後ろで動かす(朝のまとめと通知を遅らせない)
  void favorHourly().catch((e) => console.error("favor: hourly failed", e instanceof Error ? e.message : e));
  // 眠っていた間に仕切れなかった、声の会話の要約(#1837)
  leadSoon();

  const today = todayStr();
  const hour = new Date().getHours();
  let digestSent = false;
  let pushDelivered = 0;

  if (pushEnabled() && hour >= DIGEST_HOUR && !alreadySent("daily_digest", today)) {
    const d = new Date(`${today}T00:00:00`);
    d.setDate(d.getDate() + 1);
    const tomorrow = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

    const surfaced = promotedToday(today);
    // AI停滞は専用行で通知するので、期限系の行からは除外して二重に騒がない。
    // 束はホームの停滞レーダーと同じ(STALE_BUNDLE)。AI担当の Backlog は自分が止めている物として別の行に出す
    const stale = staleTasks();
    const aiStale = stale.filter((s) => STALE_BUNDLE[s.kind] === "ai");
    const aiBacklog = stale.filter((s) => s.kind === "ai_backlog");
    const aiStaleIds = new Set([...aiStale, ...aiBacklog].map((s) => s.task.id));
    const overdue = tasksDueOn("<", today).filter((t) => !aiStaleIds.has(t.id));
    const dueToday = tasksDueOn("=", today).filter((t) => !aiStaleIds.has(t.id));
    const dueTomorrow = tasksDueOn("=", tomorrow).filter((t) => !aiStaleIds.has(t.id));
    const lines: string[] = [];
    // 秘書の朝の報告(#1754)。きょう聞く事があれば先頭に。通知の回数は増やさず、このまとめに入れる
    const stall = stallDigestLine();
    if (stall) lines.push(stall);
    if (overdue.length) lines.push(`⚠ 締切超過 ${overdue.length}件: ${titles(overdue)}`);
    if (dueToday.length) lines.push(`今日締切 ${dueToday.length}件: ${titles(dueToday)}`);
    if (dueTomorrow.length) lines.push(`明日締切 ${dueTomorrow.length}件: ${titles(dueTomorrow)}`);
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
    if (unreviewed.length) lines.push(`📦 完了にするか選ぶ報告 ${unreviewed.length}件: ${titles(unreviewed, 2)}`);
    if (aiStale.length)
      lines.push(`🤖 AI委任で止まっている ${aiStale.length}件: ${titles(aiStale.map((s) => s.task))}`);
    if (aiBacklog.length)
      lines.push(`📦 AIへ出していない(Backlog のAI委任) ${aiBacklog.length}件: ${titles(aiBacklog.map((s) => s.task))}`);

    const released = releasedRecently();
    if (released.length)
      lines.push(`🔓 AIが来ず共有プールへ戻した ${released.length}件: ${titles(released)}`);

    // 暗号化したバックアップが8日以上取れていない(#906 の B3。GitHub Actions が止まっても気づけなかった)
    const backup = backupStaleLine();
    if (backup) lines.push(backup);
    // Omi からの会話の取り込みが止まっている(#1131 の B。止まったら知らせると約束した)
    const omiStale = omiSyncStaleLine();
    if (omiStale) lines.push(omiStale);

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

  // 持っている通知(#646)のうち、時刻の来た物を片付ける。サーバーが眠っていた間の分を、ここで拾う
  pushDelivered += await flushDuePushes();
  prunePushLog();
  // 秘書(#1754): 計画の今の詰まりを選び直し、夕方は担当の AI に止まった訳を聞く。通知は送らない。失敗しても、ほかの仕事は続ける
  try {
    runChiefHourly();
  } catch (e) {
    console.error("chief: hourly failed", e instanceof Error ? e.message : e);
  }
  // 秘書の育ちの1行(#1371)。合った割合が上がった週を、窓に出す。通知は送らない
  try {
    postGrowthLines();
  } catch (e) {
    console.error("growth: hourly failed", e instanceof Error ? e.message : e);
  }
  // クローン(#1261)の週の回と、下書きの回(段2)。時が来ていれば後ろで動かし始める(待たない)。サーバーが眠っていても、毎時ここで確かめる
  kickHourly();

  // AIのおすすめ(#401): 開きそうな時刻に1日1回。おすすめが出た後に開いていれば、画面で見えたので送らない
  let suggestSent = false;
  if (pushEnabled() && !nightHold() && !alreadySent("suggestions", today)) {
    const r = suggestionNotice();
    if ("notice" in r) {
      pushDelivered += await sendPushToAll({ title: r.notice.title, body: r.notice.body, url: r.notice.url, tag: "suggestions" });
      markNotified(r.notice.ids);
      markSent("suggestions", today);
      suggestSent = true;
    } else if (r.skip === "seen" && r.ids) {
      markNotified(r.ids);
    }
  }

  return { promoted: promoted.length, digestSent, suggestSent, pushDelivered, ...(compacted ? { compacted } : {}), ...(omi ? { omi } : {}) };
}

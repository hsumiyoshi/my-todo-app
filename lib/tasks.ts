import { randomUUID } from "node:crypto";
import { holidayName } from "./holidays";
import { raiseDailyMarks } from "./dailyMark";
import { DOW_RECUR, NTH_RECUR, nextCalendarDay, onCalendarDay, RECUR_PATTERN } from "./recur";
import { and, asc, desc, eq, gt, inArray, lt, lte, isNotNull, isNull, like, ne, notInArray, notLike, or, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "./db";
import { dropStored } from "./fileStore";
import {
  activityLog,
  attachments,
  notificationLog,
  OPEN_STATUSES,
  questions,
  TASK_STATUSES,
  tasks,
  type TaskRow,
  type TaskStatus,
  taskDeps,
  taskFiles,
  dayNotes,
  referenceItems,
  referenceUses,
} from "./schema";
import type { Actor } from "./auth";
import { ARCHIVE_OPTION, archivesWithOptions, isArchiveAnswer, isTakeBackAnswer, isWriteInOption, normalizeAnswer, TAKE_BACK_OPTION, takesBackWithOptions } from "./answerTarget";
import { dispatchAiTask, dispatchDependents, notifyDelivered, notifyReply } from "./dispatch";
import { keepGoingTonight } from "./pushQueue";
import { saysKeepGoing } from "./nightRule";
import type { Tidy } from "./topicRules";
import { CLAIM_TTL_MS, claimActive, isReportPending, planTransition, REPORT_PENDING_EDITABLE, reportedByMine } from "./transitions";
import { markRead, unreadHumanComments, unreadMessage } from "./aiReads";
import { latestAlertByTask, repliesToAlert } from "./alertReply";
import { isWaitingOn, placeOf, WAITING_PLACE } from "./place";
import { stepPositions } from "./plans";
import { normText, searchTokens } from "./graphSearch";
import { noteMoved } from "./movedStore";
import { normalizeSteps } from "./stepRules";
import { planLabel } from "./planLabel";
import { planPinOf } from "./themeFixes";
import { aiRunActorError, parseAiRun } from "./aiRun";
import { recordAiChange, taskAddFields, taskChangeDiff } from "./aiChangeLog";
import type { Decision, Pick as DecisionPick } from "./reportDecisions";
import { CLONE_ACTOR, differedReportDraft, reopenReportDraft, resolveReportDraft } from "./clone/outcome";
import { draftsSoon } from "./clone/soon";
import { isTaskless, tasklessError } from "./taskless";
import { pendingFor, pendingSends, sentCall, sentOwner, sentSince, takenBySend } from "./sent";
import { withoutAttachmentNotes } from "./attachmentNoteText";
import { readTalk, talkPutBack, type Talk } from "./talk";
import { fromHuman, type Pen, TALK_PEN, textForAi, voiced } from "./pen";
import { isAppActor } from "./live/app";
import { inTalk } from "./live/talks";

export { CLAIM_TTL_MS, claimActive, isReportPending };

/** サーバーのローカルタイムゾーンでの今日 (YYYY-MM-DD) */
export function todayStr(): string {
  return new Date().toLocaleDateString("sv-SE");
}

function nowIso(): string {
  return new Date().toISOString();
}

/** API/画面向けのタスク表現(tags/links/steps を配列に展開) */
export interface Task extends Omit<TaskRow, "tags" | "links" | "steps" | "talk"> {
  /** 完了した後のやり取り(#1816)の途中だけある、元の完了の控え */
  talk: Talk | null;
  tags: string[];
  links: string[];
  /** 手順(#666)。無い時は空の配列 */
  steps: string[];
  /** 一覧表示用: サブタスク数と完了数、親タスクの表示情報 */
  subtaskTotal?: number;
  subtaskDone?: number;
  parentSeq?: number | null;
  parentTitle?: string | null;
  /** 写真の取り込み(#239)から作ったタスクの、元の取り込みの番号(一覧の「写真 #N」の札) */
  sourceSeq?: number | null;
  /** 計画(親)の中で何段目か・全段の数(Archive した段は数えない) */
  parentStep?: number;
  parentTotal?: number;
}

function parseJsonArray(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

/** 手順を、列に入れる形にする。整えて(頭の番号を落とす・空の行を捨てる)、無ければ NULL */
function stepsColumn(raw: unknown): string | null {
  const steps = normalizeSteps(raw);
  return steps.length ? JSON.stringify(steps) : null;
}

export function toApi(row: TaskRow): Task {
  return { ...row, tags: parseJsonArray(row.tags), links: parseJsonArray(row.links), steps: parseJsonArray(row.steps), talk: readTalk(row.talk) };
}

/** 自動処理(浮上・通知)がactivity_logに記録するときのactor */
export const SYSTEM_ACTOR: Actor = "system";

/**
 * 浮上処理: Backlogのうち予定日(scheduled_date)が来たタスクをTodoへ自動昇格する。
 * 「だいぶ先だけどやると決めたタスク」はBacklog+予定日で寝かせておき、日が来たら勝手に浮上する。
 */
export function promoteScheduled(): Task[] {
  const db = getDb();
  const today = todayStr();
  const targets = db
    .select()
    .from(tasks)
    .where(and(eq(tasks.status, "backlog"), isNotNull(tasks.scheduledDate), sql`${tasks.scheduledDate} <= ${today}`))
    .all();
  const now = nowIso();
  for (const row of targets) {
    db.update(tasks)
      .set({ status: "todo", updatedBy: SYSTEM_ACTOR, updatedAt: now })
      .where(eq(tasks.id, row.id))
      .run();
    logActivity(row.id, SYSTEM_ACTOR, "status_change", {
      from: "backlog",
      to: "todo",
      reason: "scheduled_date_reached",
    });
  }
  const promoted = targets.map((row) => toApi({ ...row, status: "todo" }));
  for (const t of promoted) {
    if (t.assigneeType === "ai") void dispatchAiTask(t, SYSTEM_ACTOR);
  }
  return promoted;
}

let lastPromotionCheck = 0;

/** 通常のAPIアクセスに便乗して浮上処理を回す(60秒に1回まで) */
export function maybePromoteScheduled(): void {
  const now = Date.now();
  if (now - lastPromotionCheck < 60_000) return;
  lastPromotionCheck = now;
  promoteScheduled();
  releaseStaleAssignments();
}

/**
 * 担当AIを名指ししたまま未着手で止まっているタスクを共有プールへ戻す。
 * 名指しされたセッションが二度と来ないと、他のセッションからは永久に見えない(forMeで弾かれる)。
 * 停滞レーダーの ai_unstarted と同じ条件で、担当AIの指定だけを外す
 */
/** 最後に作業中へ移した操作者 */
export function lastDoingBy(id: string): string | null {
  return lastDoing(id)?.actor ?? null;
}

/**
 * 人間担当を手伝うAIの claim の後で、人間が自分で作業中にしたか(人間が引き取った)。
 * 作業中の欄の印・回答での占有の戻し・claim の取り直しの記録で同じ判定を使う
 */
export function humanTookOver(id: string, actor: string): boolean {
  const d = lastDoing(id);
  const c = lastClaimAt(id, actor);
  return d?.actor === "human" && !!c && d.at > c;
}

/** そのセッションが最後に claim した記録の時刻(claim_task と、作業中にした時の自動の claim) */
export function lastClaimAt(id: string, actor: string): string | null {
  return (
    getDb()
      .select({ at: activityLog.createdAt })
      .from(activityLog)
      .where(and(eq(activityLog.taskId, id), eq(activityLog.action, "claim"), eq(activityLog.actor, actor)))
      .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
      .get()?.at ?? null
  );
}

/** 最後に作業中へ動かした記録(誰が・いつ)。回答・取り下げで台帳が戻した記録は数えない */
export function lastDoing(id: string): { actor: string; at: string } | null {
  for (const log of getDb()
    .select()
    .from(activityLog)
    .where(and(eq(activityLog.taskId, id), eq(activityLog.action, "status_change")))
    .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
    .limit(20)
    .all()) {
    try {
      const d = JSON.parse(log.detail ?? "{}");
      // 回答で台帳が作業中へ戻した記録は、誰かが作業中にした記録に数えない(人間の作業中に見えた)
      if (d.to === "doing" && d.reason !== "answer" && d.reason !== "withdraw") return { actor: log.actor, at: log.createdAt };
    } catch {
      // 壊れた記録は飛ばす
    }
  }
  return null;
}

/**
 * 人間がこのAIを名指しし(「送って渡す」や担当の選び直し)、その後にこのAIが答えた(コメントした)か(#823)。
 * 答えただけで着手しないまま24時間たった時は、共有プールへ移さず、担当を人間に戻す。
 * 人間は質問のつもりで渡す事があり、答えの後にタスクが他のAIの拾う所へ流れて、自分の物に戻せなかった
 */
export function answeredAfterHumanHandOver(id: string, aiId: string): boolean {
  let answered = false;
  for (const log of getDb()
    .select()
    .from(activityLog)
    .where(eq(activityLog.taskId, id))
    .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
    .limit(200)
    .all()) {
    if (log.action === "comment" && log.actor === `ai:${aiId}`) answered = true;
    if (log.action !== "update") continue;
    let d: Record<string, unknown> | null = null;
    try {
      d = JSON.parse(log.detail ?? "{}");
    } catch {
      continue;
    }
    // いちばん新しい担当の変更(今の名指しを決めた物)を、人間がしたか
    if (d && "assigneeId" in d) return log.actor === "human" && answered;
  }
  return false;
}

export function releaseStaleAssignments(): Task[] {
  const db = getDb();
  const released: Task[] = [];
  for (const item of staleTasks()) {
    if (item.kind !== "claim_expired" && !(item.kind === "ai_unstarted" && item.task.assigneeId)) continue;
    const t = item.task;
    const aiOwned = t.assigneeType === "ai";
    // 人間が渡したAIが、答えただけで着手しない(#823)。繰り返しの物は、次の回の名指しの決まりがあるので今までどおり
    // 送った文(#1792)で担当が AI に変わった物は、AI が止まったら人間に戻す。人間は担当を選んでいないので、共有プールへは流さない
    const sentBack = aiOwned && takenBySend(t.id);
    const backToHuman = sentBack || (item.kind === "ai_unstarted" && aiOwned && !!t.assigneeId && !t.recur && answeredAfterHumanHandOver(t.id, t.assigneeId));
    // 状態と担当の変更は updateTask を通す(副作用の表 lib/transitions.ts を自動の戻しにも効かせる)。
    // - 占有が切れたAIの作業中(セッションが途中で落ちた): Todo に戻して共有プールへ。途中経過はコメントに残っている前提
    // - 人間担当をAIが占有したまま止まった: 占有だけ外す(状態と担当は人間の物なので触らない)
    // - 名指しのAIが着手しない: 名指しだけ外す
    if (sentBack) {
      updateTask(t.id, { status: "todo", assigneeType: "human", assigneeId: "" }, SYSTEM_ACTOR);
    } else if (item.kind === "claim_expired" && aiOwned) {
      updateTask(t.id, { status: "todo", assigneeId: "" }, SYSTEM_ACTOR);
    } else if (item.kind === "claim_expired" && t.status === "doing" && t.claimedBy && lastDoingBy(t.id) === t.claimedBy) {
      // 人間担当をAIが作業中にしたまま止まった: 人間が始めていない「作業中」を残さず Todo へ戻す
      updateTask(t.id, { status: "todo" }, SYSTEM_ACTOR);
    } else if (item.kind === "ai_unstarted" && backToHuman) {
      updateTask(t.id, { assigneeType: "human", assigneeId: "" }, SYSTEM_ACTOR);
    } else if (item.kind === "ai_unstarted") {
      updateTask(t.id, { assigneeId: "" }, SYSTEM_ACTOR);
    }
    // Todo のまま占有が切れた物は状態が変わらないので、占有は直接外す
    const row = db.select().from(tasks).where(eq(tasks.id, t.id)).get();
    if (!row) continue;
    if (row.claimedBy) {
      db.update(tasks)
        .set({ claimedBy: null, claimedAt: null, updatedBy: SYSTEM_ACTOR, updatedAt: nowIso() })
        .where(eq(tasks.id, t.id))
        .run();
    }
    // 外した担当と占有者を1件の記録に残す。繰り返しの次回分は、この記録から元の名指しを引き継ぐ
    logActivity(t.id, SYSTEM_ACTOR, "release", {
      reason: item.kind,
      releasedAssignee: aiOwned ? t.assigneeId : null,
      releasedClaim: t.claimedBy,
      ...(backToHuman ? { returnedTo: "human" } : {}),
    });
    if (!aiOwned) continue;
    logActivity(t.id, SYSTEM_ACTOR, "comment", {
      kind: "note",
      text:
        sentBack
          ? `🔓 AI の作業が24時間止まったため、担当をあなたに戻した。途中の作業はコメントを参照`
          : backToHuman
          ? `🔓 担当AI ai:${t.assigneeId} は答えを返したが、24時間着手しなかったため、担当をあなたに戻した`
          : item.kind === "ai_unstarted"
          ? t.scheduledDate && t.scheduledDate > todayStr()
            ? `🔓 締切を過ぎたため、担当AI ai:${t.assigneeId} の名指しを外して共有プールに戻した(予定日 ${t.scheduledDate} は先送りのまま)`
            : `🔓 担当AI ai:${t.assigneeId} が24時間着手しなかったため、共有プール(どのAIセッションでも可)に戻した${
                !t.recur
                  ? ""
                  : missedBefore(t)
                    ? "。前の回も来なかったため、次回分からは名指しを外す"
                    : "。次回分も同じ名指しで作り、2回続けて来なければ名指しを外す"
              }`
          : t.claimedBy
            ? `🔓 ${t.claimedBy} の作業が24時間止まったため、Todo に戻して共有プールに入れた。途中の作業はコメントを参照`
            : "🔓 作業中のまま24時間AIが着手しなかったため、Todo に戻して共有プールに入れた",
    });
    const after = toApi(db.select().from(tasks).where(eq(tasks.id, t.id)).get()!);
    released.push(after);
    // 作業中 → Todo は updateTask が通知する。Todo のままの物だけここで通知する
    // 片付けを望んだらしい回答の委任は起こさない(ふだんの更新と同じ判定にする)
    if (!backToHuman && t.status === "todo" && !isWaitingOn(t) && !archiveRequestPending(t.id)) void dispatchAiTask(after, SYSTEM_ACTOR);
  }
  return released;
}

function addDays(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T00:00:00`);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export interface Reminders {
  /** 期限超過 or 期限が3日以内(未完了) */
  dueSoon: Task[];
  /** Backlogで寝かせ中(予定日が未来)。近い順 */
  upcoming: Task[];
}

/** ⏰リマインダー用: 期限接近タスクと浮上待ちタスク */
export function listReminders(): Reminders {
  maybePromoteScheduled();
  const db = getDb();
  const today = todayStr();
  const horizon = addDays(today, 3);
  const dueSoon = db
    .select()
    .from(tasks)
    .where(
      and(
        notInArray(tasks.status, ["done", "archived"]),
        isNotNull(tasks.dueDate),
        sql`${tasks.dueDate} <= ${horizon}`,
        // 寝かせ中のBacklog(予定日が未来=浮上待ち)は締切接近で騒がせない。
        // 浮上は予定日だけで決まる(締切は浮上日として扱わない)
        sql`NOT (${tasks.status} = 'backlog' AND ${tasks.scheduledDate} IS NOT NULL AND ${tasks.scheduledDate} > ${today})`
      )
    )
    .orderBy(asc(tasks.dueDate), asc(tasks.createdAt))
    .all()
    .map(toApi);
  // 浮上待ち = Backlogで予定日が未来のタスク(予定日が来ると自動でTodoへ浮上する)
  const upcoming = db
    .select()
    .from(tasks)
    .where(and(eq(tasks.status, "backlog"), sql`${tasks.scheduledDate} > ${today}`))
    .orderBy(asc(tasks.scheduledDate), asc(tasks.createdAt))
    .all()
    .map(toApi);
  return { dueSoon, upcoming };
}

export type ViewName = "today" | "inbox" | "due" | "timeline" | "horizon" | "calendar";

/** YYYY-MM-DD形式かつ実在する日付のみ受け付ける(2026-13-99の混入防止) */
/**
 * タスクの入力の型と範囲を確かめる(REST・MCP・画面のどこから来ても同じ)。
 * 型の違う値は 500 を出したり、優先度の並びを NaN にしたりする。未知のキーは捨てる
 */
// 24:00 は見積りに合わせた終わりの頭打ちで使うので通す。99:99 のような時刻は断る
const DATETIME = /^\d{4}-\d{2}-\d{2}T(([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?|24:00(:00)?)$/;
const opt = <T extends z.ZodType>(t: T) => t.nullable().optional();
const TASK_FIELDS = z.object({
  title: z.string().max(500, "タイトルは500文字まで").optional(),
  description: opt(z.string().max(100_000)),
  status: z.string().optional(),
  dueDate: opt(z.string().max(10)),
  scheduledDate: opt(z.string().max(10)),
  timeBlockStart: opt(z.union([z.literal(""), z.string().regex(DATETIME, "YYYY-MM-DDTHH:MM:SS の形式")])),
  timeBlockEnd: opt(z.union([z.literal(""), z.string().regex(DATETIME, "YYYY-MM-DDTHH:MM:SS の形式")])),
  estimateMin: opt(z.number().int().min(0).max(10_000)),
  actualMin: opt(z.number().int().min(0).max(10_000)),
  project: opt(z.string().max(200)),
  tags: opt(z.array(z.string().max(100)).max(50)),
  priority: opt(z.number().int().min(0).max(3)),
  parentId: opt(z.string().max(100)),
  acceptance: opt(z.string().max(20_000)),
  links: opt(z.array(z.string().max(2_000)).max(50)),
  // 手順(#666)。ここは壊れた入力だけを断る。AI に求める形(7行まで・1行60字まで)は、MCP の道具が確かめる(lib/stepRules.ts)
  steps: opt(z.array(z.string().max(500)).max(50)),
  assigneeType: opt(z.enum(["human", "ai"])),
  assigneeId: opt(z.string().max(100)),
  waitingFor: opt(z.string().max(500)),
  sortOrder: opt(z.number().finite()),
  recur: opt(z.string().max(16)),
  // 期間の印(#737)。予定日と締切の両方がそろった時だけ効く(lib/span.ts)
  span: opt(z.boolean()),
  // AI のモデルと effort(#1061)。決まった名前かは lib/aiRun.ts が確かめる。決めるのは人間だけ
  aiModel: opt(z.string().max(20)),
  aiEffort: opt(z.string().max(20)),
  // recurFrom(繰り返しの前の回)は入力で受けない。台帳が次回分を作る時だけ内部で付ける
  // (受けると、偽の次回分で人間の日課の連なりに割り込めた)
});

const STRING_FIELDS = new Set([
  "description", "dueDate", "scheduledDate", "timeBlockStart", "timeBlockEnd", "project",
  "parentId", "acceptance", "assigneeId", "waitingFor", "recur", "aiModel", "aiEffort",
]);

/** AI のモデルと effort を確かめる(#1061)。人間(と日課を写す台帳)だけが決める。決まった名前でなければ断る */
function checkAiRun(input: { aiModel?: unknown; aiEffort?: unknown }, actor: Actor) {
  const who = aiRunActorError(input, actor);
  if (who) throw new ValidationError(who);
  const run = parseAiRun(input);
  if (run.error) throw new ValidationError(run.error);
  return run;
}

function parseTaskFields(raw: unknown): Partial<TaskInput> {
  const result = TASK_FIELDS.safeParse(raw ?? {});
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new ValidationError(`invalid ${issue.path.join(".") || "input"}: ${issue.message}`);
  }
  // null は「未指定(作成時)/解除(更新時)」として、従来の空文字と同じに扱う(文字列の欄は空文字にそろえる)
  const data: Record<string, unknown> = { ...result.data };
  for (const [key, value] of Object.entries(data)) {
    if (value !== null) continue;
    if (key === "status" || key === "title") delete data[key];
    else if (STRING_FIELDS.has(key)) data[key] = "";
  }
  return data as Partial<TaskInput>;
}

/** 取り込み元は、写真の付いたタスク(写真の取り込み)であること(#239)。番号の打ち間違いで、関係の無いタスクを指さない */
function assertCaptureSource(id: string) {
  const db = getDb();
  if (!db.select({ id: tasks.id }).from(tasks).where(eq(tasks.id, id)).get()) throw new ValidationError(`sourceTaskId not found: ${id}`);
  if (!db.select({ id: attachments.id }).from(attachments).where(eq(attachments.taskId, id)).get()) {
    throw new ValidationError("sourceTaskId には、写真の付いた取り込みのタスクを指定してください");
  }
}

/** 親タスクは実在し、自分自身・自分の子ではないこと(循環すると一覧と指示書が無限に辿る) */
function assertParent(parentId: string | null | undefined, selfId: string | null) {
  if (!parentId) return;
  const db = getDb();
  if (selfId && parentId === selfId) throw new ValidationError("自分自身を親にはできません");
  let cursor: string | null = parentId;
  for (let i = 0; cursor && i < 50; i++) {
    const row = db.select({ id: tasks.id, parentId: tasks.parentId }).from(tasks).where(eq(tasks.id, cursor)).get();
    if (!row) {
      if (i === 0) throw new ValidationError(`parent not found: ${parentId}`);
      break; // 途中の親が消えていても、そこで連なりは終わる(循環ではない)
    }
    if (selfId && row.parentId === selfId) throw new ValidationError("自分の子孫を親にはできません");
    cursor = row.parentId;
  }
}

/** タイムブロックは終了が開始より後 */
function assertBlockOrder(start: string | null | undefined, end: string | null | undefined) {
  // 日付の部分も確かめる(2026-02-31T10:00 を通していた)
  for (const [v, f] of [[start, "timeBlockStart"], [end, "timeBlockEnd"]] as const) {
    if (v) assertDateField(v.slice(0, 10), f);
  }
  if (start && end && end <= start) throw new ValidationError("タイムブロックの終了は開始より後にしてください");
}

/**
 * 時間枠の日付と予定日(やる日)をそろえる(24回目)。片方だけ動かすと、移した先の日のタイムラインから消えた。
 * - 予定日だけを動かしたら、時間枠を同じ時刻のまま新しい日へ移す
 * - 時間枠だけを置いた・動かしたら、予定日をその日にする
 * どちらも送られた時は、送られたとおりにする。予定日を消した時と時間枠を外した時は、もう片方を残す
 */
export function alignBlockWithSchedule(
  patch: { scheduledDate?: string; timeBlockStart?: string; timeBlockEnd?: string },
  existing: { scheduledDate: string | null; timeBlockStart: string | null; timeBlockEnd: string | null }
): void {
  const day = (iso: string) => iso.slice(0, 10);
  if (patch.scheduledDate && patch.timeBlockStart === undefined && existing.timeBlockStart) {
    const from = day(existing.timeBlockStart);
    if (from !== patch.scheduledDate) {
      const shift = (Date.parse(`${patch.scheduledDate}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000;
      const move = (iso: string) => `${addDays(day(iso), shift)}${iso.slice(10)}`;
      patch.timeBlockStart = move(existing.timeBlockStart);
      if (existing.timeBlockEnd && patch.timeBlockEnd === undefined) patch.timeBlockEnd = move(existing.timeBlockEnd);
    }
  }
  if (patch.timeBlockStart && patch.scheduledDate === undefined && day(patch.timeBlockStart) !== existing.scheduledDate) {
    patch.scheduledDate = day(patch.timeBlockStart);
  }
}

/**
 * 人間が予定日(やる日)を締切より後へ動かしたら、締切も同じ日へ動かす(#1021)。動かしたら true。
 * 人間は「予定を締め切り以降にしたら締切日も連動して変わって欲しい」と書いた。一覧の移動(rescheduleTask)は前から揃えていたが、
 * 詳細の日付・時刻の移動では締切が残り、締切を過ぎた赤い印が付いたままになった。
 * AI の更新では動かさない(締切は外部との約束。AI が黙って延ばさない)。同じ更新で締切も送った時・締切が無い時は、送ったとおりにする。
 * Backlog の予定日は、やる日でなく浮上日(寝かせて、また出す日)なので、締切を動かさない
 */
export function followDueToSchedule(
  patch: { scheduledDate?: string; dueDate?: string; status?: string },
  existing: { dueDate: string | null; status: string },
  actor: string
): boolean {
  if (actor !== "human" || !patch.scheduledDate || patch.dueDate !== undefined) return false;
  if ((patch.status ?? existing.status) === "backlog") return false;
  if (!existing.dueDate || patch.scheduledDate <= existing.dueDate) return false;
  patch.dueDate = patch.scheduledDate;
  return true;
}

function assertDateField(value: string | undefined, field: string): void {
  if (!value) return;
  const valid =
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    new Date(`${value}T00:00:00`).toLocaleDateString("sv-SE") === value;
  if (!valid) throw new ValidationError(`invalid ${field}: ${value} (YYYY-MM-DD)`);
}

export interface TaskFilters {
  view?: ViewName;
  /** view=timeline の対象日 (YYYY-MM-DD)。省略時は今日 */
  date?: string;
  /** view=calendar の期間 (YYYY-MM-DD、両端を含む)。週・月のカレンダーが使う */
  from?: string;
  to?: string;
  statuses?: string[];
  tag?: string;
  project?: string;
  assigneeType?: string;
  q?: string;
  /**
   * 完了・Archive の一覧だけ、新しく閉じた順にこの件数まで返す(#457)。
   * 画面が15秒ごとに全件(約60万バイト)を取り直していた。ほかの一覧では使わない(開いている物は全部出す)
   */
  limit?: number;
}

/** 件数を絞れる一覧(閉じた物だけ) */
const CLOSED_LIST = ["done", "archived"];

export function listTasks(filters: TaskFilters): Task[] {
  maybePromoteScheduled();
  const db = getDb();
  const conditions = [];
  let orderBy = [
    sql`${tasks.sortOrder} IS NULL`,
    asc(tasks.sortOrder),
    desc(tasks.createdAt),
  ];

  if (filters.view === "today") {
    const today = todayStr();
    conditions.push(
      // Inboxは未整理なので「今日」に含めない(人間のホームと同じ母集合にする)
      notInArray(tasks.status, ["done", "archived", "inbox"]),
      or(
        sql`${tasks.scheduledDate} <= ${today}`,
        sql`${tasks.dueDate} <= ${today}`
      )!
    );
  } else if (filters.view === "inbox") {
    conditions.push(eq(tasks.status, "inbox"));
  } else if (filters.view === "horizon") {
    // ホーム画面と同じ母集合: 未完了すべて(クライアント/AI側で期限軸にグルーピングする)
    conditions.push(notInArray(tasks.status, ["done", "archived"]));
  } else if (filters.view === "timeline") {
    // 対象日にタイムブロック配置済みのタスク + 配置候補。
    // 配置済みはステータスを問わない(done/archived も取り消し線付きで枠に出す)。
    // 配置候補は未完了のうち、Todo/Doing(=着手対象なので日付に関係なく常に)と、
    // その日にやる予定/期限が合う他ステータスのタスク。
    // クライアント側で timeBlockStart の有無により2つに分ける。
    const date = filters.date ?? todayStr();
    const dateMatched =
      date === todayStr()
        ? or(sql`${tasks.scheduledDate} <= ${date}`, sql`${tasks.dueDate} <= ${date}`)!
        : or(eq(tasks.scheduledDate, date), eq(tasks.dueDate, date))!;
    const candidates = and(
      notInArray(tasks.status, ["done", "archived"]),
      or(inArray(tasks.status, ["todo", "doing"]), dateMatched)!
    )!;
    conditions.push(or(like(tasks.timeBlockStart, `${date}%`), candidates)!);
    orderBy = [asc(tasks.timeBlockStart), asc(tasks.createdAt)];
  } else if (filters.view === "calendar") {
    // 週・月のカレンダー: 期間内にタイムブロック・予定日・締切のどれかがあるタスク。
    // 完了も取り消し線付きで出す(何をやったかの記録として)。Archive は出さない
    // 期間の印(#737)の物は、始まりと終わりが表示の外でも、表示の日をまたげば出す(週の帯に出す)。
    // 31回目の e2e で、日曜に開くと、週をまるごと覆う期間の帯が出なかった(予定日も締切も週の外だった)
    const from = filters.from ?? todayStr();
    const to = filters.to ?? from;
    const toNext = addDays(to, 1);
    conditions.push(
      notInArray(tasks.status, ["archived"]),
      or(
        and(sql`${tasks.timeBlockStart} >= ${from}`, sql`${tasks.timeBlockStart} < ${toNext}`),
        and(sql`${tasks.scheduledDate} >= ${from}`, sql`${tasks.scheduledDate} <= ${to}`),
        and(sql`${tasks.dueDate} >= ${from}`, sql`${tasks.dueDate} <= ${to}`),
        and(eq(tasks.span, true), sql`${tasks.scheduledDate} < ${from}`, sql`${tasks.dueDate} > ${to}`)
      )!
    );
    orderBy = [asc(tasks.timeBlockStart), asc(tasks.createdAt)];
  } else if (filters.view === "due") {
    conditions.push(isNotNull(tasks.dueDate), notInArray(tasks.status, ["done", "archived"]));
    orderBy = [asc(tasks.dueDate), asc(tasks.createdAt)];
  }

  if (filters.statuses?.length) {
    // 他者待ちは「Todo + 待ち相手」で持つ(lib/place.ts)。waiting_ext を頼まれたら待ち相手のある Todo を返す
    const valid = filters.statuses.filter((s) => s !== WAITING_PLACE && (TASK_STATUSES as readonly string[]).includes(s));
    const waitingOn = and(eq(tasks.status, "todo"), sql`trim(coalesce(${tasks.waitingFor}, '')) <> ''`)!;
    if (filters.statuses.includes(WAITING_PLACE) && !valid.includes("todo")) {
      conditions.push(valid.length ? or(inArray(tasks.status, valid), waitingOn)! : waitingOn);
    } else if (valid.length) conditions.push(inArray(tasks.status, valid));
  }
  if (filters.tag) {
    conditions.push(like(tasks.tags, `%${JSON.stringify(filters.tag)}%`));
  }
  if (filters.project) {
    conditions.push(eq(tasks.project, filters.project));
  }
  if (filters.assigneeType) {
    conditions.push(eq(tasks.assigneeType, filters.assigneeType));
  }
  if (filters.q) {
    // "#12" や "12" は番号で探す(全角で打っても同じ)。それ以外は、題名・説明・コメントから探す。
    // 探し方は依存図と同じ(#644。lib/graphSearch.ts): 空白で区切った語を、すべて含む物。全角と半角・大文字と小文字の違いは見ない。
    // 語ごとに、題名・説明・コメントのどれかに入っていればよい(題名に1語、説明にもう1語でも当たる)
    const seqMatch = normText(filters.q).trim().match(/^#?(\d+)$/);
    if (seqMatch) {
      conditions.push(eq(tasks.seq, Number(seqMatch[1])));
    } else {
      for (const token of searchTokens(filters.q)) {
        conditions.push(
          or(
            sql`instr(norm_text(${tasks.title}), ${token}) > 0`,
            sql`instr(norm_text(${tasks.description}), ${token}) > 0`,
            // 手順(#666)の中の語でも探せる
            sql`instr(norm_text(${tasks.steps}), ${token}) > 0`,
            sql`${tasks.id} IN (SELECT task_id FROM activity_log WHERE action IN ('comment', 'memo') AND instr(norm_text(detail), ${token}) > 0)`
          )!
        );
      }
    }
  }

  const limited =
    !!filters.limit && !filters.view && !!filters.statuses?.length && filters.statuses.every((st) => CLOSED_LIST.includes(st));
  if (limited) orderBy = [desc(sql`coalesce(${tasks.completedAt}, ${tasks.updatedAt})`), desc(tasks.createdAt)];
  const query = db
    .select()
    .from(tasks)
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(...orderBy);
  const rows = limited ? query.limit(filters.limit!).all() : query.all();
  const result = rows.map(toApi);

  // サブタスク進捗(n/m)と、子タスク行の「↳ 親」表示用の情報を付与
  const ids = rows.map((r) => r.id);
  if (ids.length > 0) {
    const childStats = db
      .select({
        parentId: tasks.parentId,
        total: sql<number>`count(*)`,
        done: sql<number>`sum(CASE WHEN ${tasks.status} = 'done' OR ${tasks.talk} IS NOT NULL THEN 1 ELSE 0 END)`,
      })
      .from(tasks)
      // Archive した段は数えない(ホームの「走っている計画」と同じ数え方。やめた段で分母が膨らまない)
      .where(and(inArray(tasks.parentId, ids), ne(tasks.status, "archived")))
      .groupBy(tasks.parentId)
      .all();
    const statMap = new Map(childStats.map((c) => [c.parentId, c]));

    const parentIds = [...new Set(rows.map((r) => r.parentId).filter((v): v is string => !!v))];
    const parents = parentIds.length
      ? db
          .select({ id: tasks.id, seq: tasks.seq, title: tasks.title })
          .from(tasks)
          .where(inArray(tasks.id, parentIds))
          .all()
      : [];
    const parentMap = new Map(parents.map((par) => [par.id, par]));
    const positions = stepPositions(parentIds);
    // 写真の取り込みから作ったタスクは、元の取り込みの番号を添える(#239)
    const sourceIds = [...new Set(rows.map((r) => r.sourceTaskId).filter((v): v is string => !!v))];
    const sourceSeqs = new Map(
      (sourceIds.length ? db.select({ id: tasks.id, seq: tasks.seq }).from(tasks).where(inArray(tasks.id, sourceIds)).all() : []).map(
        (r) => [r.id, r.seq]
      )
    );

    for (const task of result) {
      if (task.sourceTaskId) task.sourceSeq = sourceSeqs.get(task.sourceTaskId) ?? null;
      const stat = statMap.get(task.id);
      if (stat) {
        task.subtaskTotal = stat.total;
        task.subtaskDone = stat.done;
      }
      if (task.parentId) {
        const par = parentMap.get(task.parentId);
        task.parentSeq = par?.seq ?? null;
        task.parentTitle = par?.title ?? null;
        const pos = positions.get(task.id);
        if (pos) {
          task.parentStep = pos.step;
          task.parentTotal = pos.total;
        }
      }
    }
  }
  return result;
}

/** タスクの子タスク一覧(作成順) */
export function getChildren(id: string): Task[] {
  return getDb()
    .select()
    .from(tasks)
    .where(eq(tasks.parentId, id))
    .orderBy(asc(tasks.createdAt))
    .all()
    .map(toApi);
}

export interface TaskInput {
  title: string;
  description?: string;
  status?: string;
  dueDate?: string;
  scheduledDate?: string;
  timeBlockStart?: string;
  timeBlockEnd?: string;
  estimateMin?: number;
  actualMin?: number;
  project?: string;
  tags?: string[];
  priority?: number;
  parentId?: string;
  acceptance?: string;
  links?: string[];
  /** 手順(#666)。人間がやる動作を、やる順に。空の配列で消す */
  steps?: string[];
  assigneeType?: string;
  /** 担当AIの識別子(例 "claude-code:haruki")。空文字で解除(=共有プール) */
  assigneeId?: string;
  waitingFor?: string;
  sortOrder?: number;
  /** 繰り返し(day / weekday / week / month / <N>d / <N>w / <N>m / dow:135 / nth:22。lib/recur.ts)。空文字で解除 */
  recur?: string;
  /** 期間の印(#737)。予定日を始まり、締切を終わりにする。両方そろった時だけ効く */
  span?: boolean;
  /** AI のモデルと effort(#1061。lib/aiRun.ts)。空文字で解除。人間だけが決める */
  aiModel?: string;
  aiEffort?: string;
}

// monthend = 毎月末日、lastbizday = 毎月の最終営業日(土日・祝日を除いた月の最後の日)
// dow:135 = 毎週 月・水・金、nth:22 = 毎月 第2火曜(#473)。書き方は lib/recur.ts の RECUR_PATTERN

function assertRecur(recur: string | undefined) {
  if (recur && !RECUR_PATTERN.test(recur)) {
    throw new ValidationError(
      `invalid recur: ${recur}(day / weekday / week / month / monthend / lastbizday / 3d / 2w / 1m / dow:135(月水金。0=日〜6=土) / nth:22(第2火曜。L は最終) の形式)`
    );
  }
}

function shiftDate(date: string, recur: string): string {
  // 曜日指定・第N◯曜日(#473)
  const calendar = nextCalendarDay(date, recur);
  if (calendar) return calendar;
  const d = new Date(`${date}T00:00:00`);
  const step = recur.match(/^(\d+)([dwm])$/);
  if (recur === "day") d.setDate(d.getDate() + 1);
  else if (recur === "weekday") {
    do d.setDate(d.getDate() + 1);
    while (d.getDay() === 0 || d.getDay() === 6);
  } else if (recur === "week") d.setDate(d.getDate() + 7);
  else if (recur === "month") return addMonths(date, 1);
  else if (recur === "monthend" || recur === "lastbizday") return nextMonthEnd(date, recur === "lastbizday");
  else if (step) {
    const n = Number(step[1]);
    if (step[2] === "d") d.setDate(d.getDate() + n);
    else if (step[2] === "w") d.setDate(d.getDate() + 7 * n);
    else return addMonths(date, n);
  }
  return d.toLocaleDateString("sv-SE");
}

/**
 * その日より後で最初の「月末日」か「最終営業日」。その月の分がまだ先ならその月、過ぎていれば翌月。
 * 「毎月」は1か月後の同じ日なので、10/30(金)→11/30(月)と、最終営業日からずれた(#153)
 */
function nextMonthEnd(date: string, businessDay: boolean): string {
  const [y, m] = date.split("-").map(Number);
  const target = (yy: number, mm: number) => {
    const d = new Date(yy, mm, 0); // mm は1始まり。その月の末日
    if (businessDay) {
      for (let i = 0; i < 31; i++) {
        const iso = d.toLocaleDateString("sv-SE");
        if (d.getDay() !== 0 && d.getDay() !== 6 && !holidayName(iso)) break;
        d.setDate(d.getDate() - 1);
      }
    }
    return d.toLocaleDateString("sv-SE");
  };
  const here = target(y, m);
  if (here > date) return here;
  return m === 12 ? target(y + 1, 1) : target(y, m + 1);
}

/**
 * nか月後。日が無い月は月末に丸める(1/31 → 2/28)。
 * 月末日は「毎月末日」として扱う(2/28 → 3/31)。setMonth の繰り上がり(1/31 → 3/3)を避ける
 */
function addMonths(date: string, n: number): string {
  const [y, m, day] = date.split("-").map(Number);
  const lastDay = (yy: number, mm: number) => new Date(yy, mm, 0).getDate(); // mm は1始まり
  const isMonthEnd = day === lastDay(y, m);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const nd = isMonthEnd ? lastDay(ny, nm) : Math.min(day, lastDay(ny, nm));
  return `${ny}-${String(nm).padStart(2, "0")}-${String(nd).padStart(2, "0")}`;
}

/**
 * nか月後を、最初の回の日(anchor)に合わせて決める。日が無い月は月末に丸める。
 * anchor が 31 なら毎月末日、30 なら 2月だけ月末、それ以外の月は30日
 */
function addMonthsAnchored(date: string, n: number, anchor: number): string {
  const [y, m] = date.split("-").map(Number);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const last = new Date(ny, nm, 0).getDate();
  return `${ny}-${String(nm).padStart(2, "0")}-${String(Math.min(anchor, last)).padStart(2, "0")}`;
}

/** 元の日付から繰り返し単位で進め、今日より後になる最初の日付 */
export function nextRecurrence(base: string, recur: string, today: string): string {
  let next = shiftDate(base, recur);
  for (let i = 0; i < 1000 && next <= today; i++) next = shiftDate(next, recur);
  return next;
}

/**
 * 繰り返しタスクの完了時に次回分を作る。次回分は Backlog+予定日 で寝かせ、日が来たら自動でTodoに浮上する。
 * 完了の取り消し→再完了で二重に作らないよう、同じ元タスクから作った未アーカイブの次回分があれば作らない
 */
function countOpenQuestions(id: string): number {
  return getDb()
    .select()
    .from(questions)
    .where(and(eq(questions.taskId, id), sql`${questions.answeredAt} IS NULL`))
    .all().length;
}

/** このタスクの直近の検収結果(approve / reject / auto / undo)。無ければ null */
/** 直近の判断の記録(自分で続けるの取り消しで、報告の時の完了と名指しを読む) */
function latestReviewDetail(id: string): Record<string, unknown> | null {
  const log = getDb()
    .select()
    .from(activityLog)
    .where(and(eq(activityLog.taskId, id), eq(activityLog.action, "review")))
    .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
    .limit(1)
    .get();
  try {
    return log ? (JSON.parse(log.detail ?? "{}") as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** 直近の状態の変化の理由(自分で続けるの後に、人間が状態を動かしたかを見る) */
function latestStatusReason(id: string): string | null {
  const log = getDb()
    .select()
    .from(activityLog)
    .where(and(eq(activityLog.taskId, id), eq(activityLog.action, "status_change")))
    .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
    .limit(1)
    .get();
  try {
    return log ? (String(JSON.parse(log.detail ?? "{}").reason ?? "") || null) : null;
  } catch {
    return null;
  }
}

export function latestReviewResult(id: string): string | null {
  const log = getDb()
    .select()
    .from(activityLog)
    .where(and(eq(activityLog.taskId, id), eq(activityLog.action, "review")))
    .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
    .limit(1)
    .get();
  if (!log) return null;
  try {
    return String(JSON.parse(log.detail ?? "{}").result ?? "") || null;
  } catch {
    return null;
  }
}

/** 報告待ちにAIが触ろうとした時の案内(#459) */
export const REPORT_PENDING_MESSAGE = "報告済みで、人間が選ぶのを待っています。人間が選ぶまで、状態も欄も動かせません。補足は add_comment で書いてください(報告したAIは、コメントで届いた詳しい事を、説明と手順の欄にだけ写せます。#876)";

/** 自動承認の記録者。#268 で自動承認をやめたので、前の記録にだけ残る。判断済みでも差し戻せる */
export const AUTO_REVIEWER = "policy:auto";

/** 相談・調査として頼んだ物(#196)。AIの報告は「答え」として知らせる。完了にするかは人間が選ぶ(#268) */
// 取り込み(#239): 写真から作ったタスクの元。作ったタスクは人間が Inbox の整理で見る
export const CONSULT_TAGS = ["相談", "調査", "取り込み"] as const;
export function isConsultation(row: { tags: string | string[] | null }): boolean {
  return parseTags(row.tags).some((t) => (CONSULT_TAGS as readonly string[]).includes(t));
}
/** 台帳の行(JSON 文字列)でも API の形(配列)でも、タグの配列にする */
function parseTags(raw: string | string[] | null): string[] {
  if (Array.isArray(raw)) return raw.map(String);
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

/**
 * 繰り返しの連なりで、この回より後の最初の開いている回。直接の次回分が完了済みなら、その先を辿る
 * (前々回を差し戻した時に前回分を開き直し、同じ日課が2本開いていた)
 */
function openSuccessor(id: string): TaskRow | undefined {
  const db = getDb();
  let cur = id;
  for (let i = 0; i < 500; i++) {
    // 同じ回から複数の次回分がある時(Archive した後に作り直した等)は、開いている物を先に見る
    const all = db.select().from(tasks).where(eq(tasks.recurFrom, cur)).orderBy(asc(tasks.createdAt)).all();
    if (all.length === 0) return undefined;
    const open = all.find((t) => !["done", "archived"].includes(t.status));
    if (open) return open;
    cur = (all.find((t) => t.status === "done") ?? all[all.length - 1]).id;
  }
  return undefined;
}

/** 完了した繰り返しの、開いている次の回。無ければ null(#1792: この回に送った文は、次の回に書く) */
export function nextRound(id: string): Task | null {
  const row = getDb().select({ recur: tasks.recur }).from(tasks).where(eq(tasks.id, id)).get();
  const next = row?.recur ? openSuccessor(id) : undefined;
  return next && !["done", "archived"].includes(next.status) ? toApi(next) : null;
}

/**
 * 「続けて依頼する」でやり直すタスク。日課は開いている次の回へ引き継ぐので、そちらを返す(reviewTask の引き継ぎと同じ)。
 * 続けて頼む時に添えた写真を、やり直す回に付ける(#430。前の回に付けると、AIの指示書に出ない)
 */
export function rejectTarget(id: string): string {
  const row = getDb().select().from(tasks).where(eq(tasks.id, id)).get();
  return (row?.recur && openSuccessor(id)?.id) || id;
}

/**
 * 繰り返しタスクの完了を取り消した時、作られた次回分がまだ誰にも触られていなければ消す
 * (取り消し→再完了で次回分が二重に見える・取り消したのに次回分が残る、を防ぐ)
 */
function removeUntouchedNextRecurrence(row: TaskRow) {
  if (!row.recur) return;
  const db = getDb();
  const next = db
    .select()
    .from(tasks)
    .where(and(eq(tasks.recurFrom, row.id), eq(tasks.status, "backlog")))
    .get();
  if (!next || next.updatedBy !== SYSTEM_ACTOR || next.createdAt !== next.updatedAt) return;
  db.delete(tasks).where(eq(tasks.id, next.id)).run();
  // 消したタスクに付いた依存関係も消す(図に行き先の無い矢印を残さない)
  db.delete(taskDeps).where(or(eq(taskDeps.taskId, next.id), eq(taskDeps.dependsOn, next.id))).run();
  logActivity(next.id, SYSTEM_ACTOR, "delete", { title: next.title, reason: "recurrence_undone" });
}

/**
 * 自動の戻しで外した名指し。その後で担当を指定し直していなければ返す。
 * 名指しの日課が1回止まっただけで、以後ずっと共有プールに落ちるのを防ぐ
 */
function releasedAssignee(id: string): string | null {
  const logs = getDb()
    .select()
    .from(activityLog)
    .where(and(eq(activityLog.taskId, id), inArray(activityLog.action, ["release", "update"])))
    .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
    .all();
  for (const log of logs) {
    try {
      const detail = JSON.parse(log.detail ?? "{}") as Record<string, unknown>;
      if (log.action === "release") return (detail.releasedAssignee as string | null) ?? null;
      // 戻しの後で人間やAIが担当を決め直した
      if ("assigneeId" in detail && log.actor !== SYSTEM_ACTOR) return null;
    } catch {
      // 壊れたdetailは飛ばす
    }
  }
  return null;
}

/**
 * 戻した名指しを次回分へ引き継ぐか。前の回でも同じ名指しが来ずに戻されていたら引き継がない
 * (名指しのセッションがもう動いていないと、毎回1日遅れて共有プールへ落ち続けた)
 */
function inheritedAssignee(row: TaskRow): string | null {
  const released = releasedAssignee(row.id);
  if (!released) return null;
  if (cameLate(row, released)) return released;
  if (row.recurFrom && releasedAssignee(row.recurFrom) === released) {
    const prev = getDb().select().from(tasks).where(eq(tasks.id, row.recurFrom)).get();
    if (!prev || !cameLate(prev, released)) return null;
  }
  return released;
}

/** 日課の前の回でも、同じ名指しが来ずに戻されていたか(戻しの記録の文言を分ける) */
function missedBefore(t: Task): boolean {
  if (!t.recurFrom || !t.assigneeId) return false;
  const prev = getDb().select().from(tasks).where(eq(tasks.id, t.recurFrom)).get();
  return !!prev && releasedAssignee(prev.id) === t.assigneeId && !cameLate(prev, t.assigneeId);
}

/** 名指しを戻した後で、その名指しのセッションが来て着手・完了したか(遅れて来た回は「来た」と数える) */
function cameLate(row: TaskRow, assignee: string): boolean {
  const actor = `ai:${assignee}`;
  if (row.completedBy === actor) return true;
  // claim だけでは「来た」に数えない(起動直後に落ちるセッションだと、名指しが永久に引き継がれた)。
  // 作業中・完了へ動かした記録だけを見る
  return getDb()
    .select({ detail: activityLog.detail })
    .from(activityLog)
    .where(and(eq(activityLog.taskId, row.id), eq(activityLog.actor, actor), eq(activityLog.action, "status_change")))
    .all()
    .some((l) => /"to":"(doing|done)"/.test(l.detail ?? ""));
}

/**
 * 差し戻しで今日へ寄せる前の予定日(一番新しい記録)。寄せていなければ null。
 * 次の回を寄せた日から数えると、月単位の日課で同じ月の回が二重に開き、締切が2か月飛んだ
 */
function plannedDateBeforeReject(id: string): string | null {
  const logs = getDb()
    .select({ detail: activityLog.detail })
    .from(activityLog)
    .where(and(eq(activityLog.taskId, id), eq(activityLog.action, "review")))
    .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
    .all();
  for (const l of logs) {
    try {
      const d = JSON.parse(l.detail ?? "{}") as { plannedDate?: unknown };
      if (typeof d.plannedDate === "string") return d.plannedDate;
    } catch {
      // 壊れた記録は飛ばす
    }
  }
  return null;
}

/**
 * 繰り返しの次の回の時間枠(#1073)。今の回の時間枠が回の日(予定日・差し戻しで寄せる前の予定日、無ければ締切)にあれば、
 * 同じ時刻・同じ長さで次の回の予定日に置く。日をまたぐ枠(23:30〜0:30)も長さで写す。それ以外は写さない
 */
export function nextBlock(
  row: Pick<TaskRow, "scheduledDate" | "dueDate" | "timeBlockStart" | "timeBlockEnd">,
  planned: string | null,
  nextDate: string | undefined
): { start: string; end?: string } | null {
  if (!row.timeBlockStart || !nextDate) return null;
  const day = row.timeBlockStart.slice(0, 10);
  const own = row.scheduledDate ?? row.dueDate ?? day;
  if (day !== own && day !== planned) return null;
  const start = `${nextDate}${row.timeBlockStart.slice(10)}`;
  if (!row.timeBlockEnd) return { start };
  const len = Date.parse(`${row.timeBlockEnd}Z`) - Date.parse(`${row.timeBlockStart}Z`);
  if (!(len > 0)) return { start };
  return { start, end: new Date(Date.parse(`${start}Z`) + len).toISOString().slice(0, 19) };
}

export function spawnNextRecurrence(row: TaskRow) {
  if (!row.recur) return;
  const db = getDb();
  const already = db
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(eq(tasks.recurFrom, row.id), sql`${tasks.status} != 'archived'`))
    .get();
  if (already) return;
  const today = todayStr();
  const recur = row.recur;
  // 毎月の繰り返しは、最初の回の「日」を基準にする。今の回の日で月末か決めると、
  // 3/30 → 4/30(4月の月末)→ 5/31 と、30日が月末へ変わってしまう
  const months = recur === "month" ? 1 : /^\d+m$/.test(recur) ? Number(recur.slice(0, -1)) : 0;
  const monthEnd = recur === "monthend" || recur === "lastbizday";
  // 曜日指定・第N◯曜日(#473)。暦の上の決まった日に来るので、締切は予定日との差(日数)を保つ
  const calendar = DOW_RECUR.test(recur) || NTH_RECUR.test(recur);
  // 月単位の繰り返しは、差し戻しで今日へ寄せる前の予定日を起点にする。寄せた日を起点にすると、
  // 11月分を10月にやり直して完了した時に次の回が10月末に戻り、締切は12月末へ2か月飛んだ
  const planned = months || monthEnd || calendar ? plannedDateBeforeReject(row.id) : null;
  const sched = planned && (!row.scheduledDate || planned > row.scheduledDate) ? planned : row.scheduledDate;
  const base = sched ?? row.dueDate ?? today;
  const firstDay = (field: "scheduledDate" | "dueDate") => {
    let cur: TaskRow | undefined = row;
    for (let i = 0; i < 500 && cur?.recurFrom; i++) {
      const parent = db.select().from(tasks).where(eq(tasks.id, cur.recurFrom)).get();
      if (!parent) break;
      cur = parent;
    }
    // 最初の回に予定日が無い(締切だけの)繰り返しは、予定日も最初の回の締切の日に合わせる。
    // 今の回の日を使うと、2月を越えた後ずっと28日になり、締切と2日ずれ続けた
    // 差し戻しで今日へ寄せた回は、寄せる前の予定日の「日」を使う。報告待ちの差し戻しは同じ回を寄せるので(#459)、
    // 最初の回を寄せると、その先の回がずっと寄せた日に揃った
    const own = cur?.[field];
    const pulled = field === "scheduledDate" && cur ? plannedDateBeforeReject(cur.id) : null;
    const d = (pulled && (!own || pulled > own) ? pulled : own) ?? (field === "scheduledDate" ? cur?.dueDate : null) ?? row[field];
    return d ? Number(d.slice(8, 10)) : null;
  };
  const step = (d: string, anchor: number | null) =>
    months && anchor ? addMonthsAnchored(d, months, anchor) : shiftDate(d, recur);
  const baseAnchor = firstDay(row.scheduledDate ? "scheduledDate" : "dueDate");
  let next = step(base, baseAnchor);
  for (let i = 0; i < 1000 && next <= today; i++) next = step(next, baseAnchor);
  // 予定日が何単位進んだかを数え、締切も同じ単位数だけ進める。
  // 日数で足すと、毎月の繰り返しで 10/5→11/5(31日)の差が締切 10/31 を 12/1 にずらす
  let steps = 0;
  for (let d = base; d < next && steps < 1000; steps++) d = step(d, baseAnchor);
  const shift = (d: string | null, anchor: number | null) => {
    if (!d) return undefined;
    let x = d;
    for (let i = 0; i < steps; i++) x = step(x, anchor);
    return x;
  };
  let nextSched = sched ? shift(sched, baseAnchor) : next;
  let nextDue = shift(row.dueDate, firstDay("dueDate"));
  // 月末日・最終営業日で、締切の前に準備の予定日がある回(予定10/26・締切10/30)は、締切で回の月を決め、
  // 予定日は締切との差を保つ。予定日から数えると、11月分が10/30に浮上して締切だけ11/30になった
  if (monthEnd && sched && row.dueDate && sched < row.dueDate) {
    const lead = Math.round((Date.parse(`${row.dueDate}T00:00:00Z`) - Date.parse(`${sched}T00:00:00Z`)) / 86400000);
    const before = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) - lead * 86400000).toISOString().slice(0, 10);
    let due = nextMonthEnd(row.dueDate, recur === "lastbizday");
    for (let i = 0; i < 1000 && before(due) <= today; i++) due = nextMonthEnd(due, recur === "lastbizday");
    nextDue = due;
    nextSched = before(due);
  }
  // 曜日指定・第N◯曜日で、型の曜日に無い準備の予定日がある回(予定11/6(金)・締切11/10(第2火曜))は、
  // 締切で回を決め、予定日は締切との差を保つ。予定日から数えると、同じ月の回が11/10にもう1本でき、
  // 締切は会議の後の土曜になった(29回目。月末日の準備日と同じ形)
  if (
    calendar &&
    sched &&
    row.dueDate &&
    sched < row.dueDate &&
    onCalendarDay(sched, recur) === false &&
    onCalendarDay(row.dueDate, recur) === true
  ) {
    const lead = Math.round((Date.parse(`${row.dueDate}T00:00:00Z`) - Date.parse(`${sched}T00:00:00Z`)) / 86400000);
    const before = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) - lead * 86400000).toISOString().slice(0, 10);
    let due = nextCalendarDay(row.dueDate, recur)!;
    for (let i = 0; i < 1000 && before(due) <= today; i++) due = nextCalendarDay(due, recur)!;
    nextDue = due;
    nextSched = before(due);
  } else if (calendar && sched && nextSched && row.dueDate) {
    // 曜日指定・第N◯曜日は回の間が一定でないので、回の数で締切を進めると予定日との差が変わる
    // (月・金の繰り返しで、予定が月・締切が水の回の次が、予定も締切も金になる)
    const lead = Math.round((Date.parse(`${row.dueDate}T00:00:00Z`) - Date.parse(`${sched}T00:00:00Z`)) / 86400000);
    nextDue = new Date(Date.parse(`${nextSched}T00:00:00Z`) + lead * 86400000).toISOString().slice(0, 10);
  }
  // 時間枠も次の回へ写す(#1073)。時刻と長さはそのまま、日付は次の回の予定日にそろえる(点線の見込み projectedTasks と同じ決まり)。
  // 前は写さず、毎晩 22:00〜22:30 の日課が、次の回から時刻の無いタスクになっていた。
  // 時間枠が回の日(予定日、無ければ締切)に無い物は、どの日に置くか決められないので写さない
  const block = nextBlock(row, sched, nextSched);
  const inherited = row.assigneeId ? null : inheritedAssignee(row);
  const created = createTask(
    {
      title: row.title,
      description: row.description ?? undefined,
      status: "backlog",
      // 予定日が無かったタスクも、次回分は予定日で浮上させる
      scheduledDate: nextSched,
      dueDate: nextDue,
      timeBlockStart: block?.start,
      timeBlockEnd: block?.end,
      estimateMin: row.estimateMin ?? undefined,
      project: row.project ?? undefined,
      tags: parseJsonArray(row.tags),
      priority: row.priority ?? undefined,
      acceptance: row.acceptance ?? undefined,
      links: parseJsonArray(row.links),
      // 手順も次の回へ写す(日課の手順を、回ごとに書き直させない。#666)
      steps: parseJsonArray(row.steps),
      assigneeType: row.assigneeType,
      assigneeId: row.assigneeId ?? inherited ?? undefined,
      recur: row.recur,
      // 人間が決めたモデルと effort も次の回へ写す(#1061)
      aiModel: row.aiModel ?? undefined,
      aiEffort: row.aiEffort ?? undefined,
    },
    SYSTEM_ACTOR,
    // 何のため(#1625)も次の回へ写す(日課の目的を、回ごとに書き直させない)
    { recurFrom: row.id, purpose: row.purpose }
  );
  // 2回続けて来なかった名指しを外した時は、次回分にそう残す(日課が共有プールに落ちたことに気づけなかった)
  const released = row.assigneeId ? null : releasedAssignee(row.id);
  if (released && !inherited) {
    addNote(
      created.id,
      `🔓 担当AI ai:${released} が2回続けて来なかったため、この回から名指しを外して共有プールにした。戻すには担当AIを指定する`,
      SYSTEM_ACTOR
    );
  }
}

/** 繰り返しの先の回(#473)。task は今開いている回、dates はまだ作られていない回の予定日(古い順) */
export interface ProjectedRecurrence {
  task: Task;
  dates: string[];
}

/**
 * 繰り返しの先の回を、タイムラインに点線で出すために数える(#473)。データベースには何も作らない。
 * 次の回は今の回を完了にした時に作るので、それより先の回は、今の回の繰り返しの設定から数えるしかない。
 * - 数えるのは、済んでいない・片付けていない繰り返しのタスク。より新しい回が開いていれば、古い方は数えない
 * - 起点は今の回の予定日(無ければ締切・時間枠の日)。次の回は完了の時と同じく、今日より後の最初の日
 * - 月単位は今の回の日に合わせる。月末日・最終営業日で締切の前に予定日がある回は、締切で月を決め、予定日は差を保つ
 * from〜to(両端を含む)に入る日だけを返す
 */
export function projectRecurrences(from: string, to: string, today = todayStr()): ProjectedRecurrence[] {
  const open = getDb()
    .select()
    .from(tasks)
    // 完了した後のやり取りの途中(#1816)の回は、済んでいる
    .where(and(isNotNull(tasks.recur), notInArray(tasks.status, ["done", "archived"]), isNull(tasks.talk)))
    .all();
  const superseded = new Set(open.map((r) => r.recurFrom).filter((id): id is string => !!id));
  const out: ProjectedRecurrence[] = [];
  for (const row of open) {
    const recur = row.recur;
    if (!recur || superseded.has(row.id)) continue;
    const base = row.scheduledDate ?? row.dueDate ?? row.timeBlockStart?.slice(0, 10);
    if (!base) continue;
    const months = recur === "month" ? 1 : /^\d+m$/.test(recur) ? Number(recur.slice(0, -1)) : 0;
    const anchor = Number(base.slice(8, 10));
    // 月末日・最終営業日で準備の予定日がある回は、締切の日で数え、予定日は締切との差だけ前にする(spawnNextRecurrence と同じ)。
    // 曜日指定・第N◯曜日で、予定日が型の曜日に無く締切が型の曜日にある回も同じ(29回目)
    const prepared = !!row.scheduledDate && !!row.dueDate && row.scheduledDate < row.dueDate;
    const calendarPrep =
      prepared &&
      (DOW_RECUR.test(recur) || NTH_RECUR.test(recur)) &&
      onCalendarDay(row.scheduledDate!, recur) === false &&
      onCalendarDay(row.dueDate!, recur) === true;
    const leadDays =
      prepared && (recur === "monthend" || recur === "lastbizday" || calendarPrep)
        ? Math.round((Date.parse(`${row.dueDate}T00:00:00Z`) - Date.parse(`${row.scheduledDate}T00:00:00Z`)) / 86400000)
        : 0;
    const before = (d: string) => (leadDays ? addDays(d, -leadDays) : d);
    const step = (d: string) => (months ? addMonthsAnchored(d, months, anchor) : shiftDate(d, recur));
    let d = step(leadDays ? row.dueDate! : base);
    for (let i = 0; i < 1000 && before(d) <= today; i++) d = step(d);
    const dates: string[] = [];
    for (let i = 0; i < 400 && before(d) <= to; i++) {
      if (before(d) >= from) dates.push(before(d));
      d = step(d);
    }
    if (dates.length > 0) out.push({ task: toApi(row), dates });
  }
  return out;
}

function assertStatus(status: string): asserts status is TaskStatus {
  if (!(TASK_STATUSES as readonly string[]).includes(status)) {
    throw new ValidationError(`invalid status: ${status}`);
  }
}

export class ValidationError extends Error {}

export function logActivity(taskId: string, actor: Actor, action: string, detail?: unknown) {
  const at = nowIso();
  getDb()
    .insert(activityLog)
    .values({
      taskId,
      actor,
      action,
      detail: detail === undefined ? null : JSON.stringify(detail),
      createdAt: at,
    })
    .run();
  noteMoved(taskId, { actor, action, detail: (detail ?? {}) as Record<string, unknown>, at });
  if (actor === "human" && MOVES_PAST_AI_NOTE.has(action)) dropAiResumeNote(taskId);
}

/**
 * 人間がコメント(回答も含む)・状態の変更でタスクを進めたら、AI が書いたしおり(#1122 の B)を外す(33回目)。
 * 報告への選択(完了にする・続けて依頼する・自分で続ける・取り下げる)は、どれも状態を変えるので、状態の変更で外れる。
 * AI のしおりは「止まった時点の次の一手」なので、人間が先へ進めると古くなる。
 * コメントではタスクの更新の時刻が動かず、古いしおりが窓の一番上とおかえりのまとめに出続け、済んだ一手を「次は」と示した。
 * 人間が書いたしおりは、人間の言葉なので外さない。題名などの書き換えでは外さない
 */
const MOVES_PAST_AI_NOTE = new Set(["comment", "status_change"]);
function dropAiResumeNote(taskId: string) {
  getDb()
    .update(tasks)
    .set({ resumeNote: null, resumeNoteAt: null, resumeNoteBy: null })
    .where(and(eq(tasks.id, taskId), isNotNull(tasks.resumeNote), ne(tasks.resumeNoteBy, "human")))
    .run();
}

/**
 * 次のタスク番号。消したタスクの番号を再利用しない(会話やコメントの「#12」が別物を指すのを防ぐ)。
 * 払い出した最大値を meta に持ち、既存の最大値とも比べる(meta が無い古い DB でも続きから振る)
 */
function nextSeq(): number {
  const db = getDb();
  const maxSeq =
    db.select({ max: sql<number>`COALESCE(MAX(${tasks.seq}), 0)` }).from(tasks).get()?.max ?? 0;
  const issued = Number(
    db.get<{ value: string } | undefined>(sql`SELECT value FROM meta WHERE key = 'task_seq'`)?.value ?? 0
  );
  const seq = Math.max(maxSeq, issued) + 1;
  db.run(sql`INSERT OR REPLACE INTO meta (key, value) VALUES ('task_seq', ${String(seq)})`);
  return seq;
}

/** 同じ人の続けての更新を1件の記録にまとめる間隔 */
const UPDATE_COALESCE_MS = 60_000;

/**
 * 「更新」の履歴を残す。同じ人が1分以内に続けて更新したら、直前の記録に重ねる。
 * 画面はタイトルや説明を打つそばから保存するので、スマホのフリック入力では1文字ごとに記録が残っていた
 */
function logUpdate(taskId: string, actor: Actor, diff: Record<string, unknown>) {
  const db = getDb();
  const last = db
    .select()
    .from(activityLog)
    .where(eq(activityLog.taskId, taskId))
    .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
    .limit(1)
    .get();
  if (last && last.action === "update" && last.actor === actor && Date.now() - Date.parse(last.createdAt) < UPDATE_COALESCE_MS) {
    let prev: Record<string, unknown> = {};
    try {
      prev = JSON.parse(last.detail ?? "{}");
    } catch {
      // 壊れた記録は上書きする
    }
    const detail = { ...prev, ...diff };
    const at = nowIso();
    db.update(activityLog)
      .set({ detail: JSON.stringify(detail), createdAt: at })
      .where(eq(activityLog.id, last.id))
      .run();
    noteMoved(taskId, { actor, action: "update", detail, at });
    return;
  }
  logActivity(taskId, actor, "update", diff);
}

/**
 * 端末が付けた識別子(clientId)で、以前に作ったタスクを探す。
 * 圏外の追加の再送で、応答だけが落ちると同じタスクが2件できていた。同じ clientId の2回目は作らずに返す
 */
export function findTaskByClientId(clientId: string): Task | null {
  // 英数字とハイフンだけ(_ や % は LIKE のワイルドカードになり、別の起票を返していた)
  if (!/^[A-Za-z0-9-]{8,64}$/.test(clientId)) return null;
  const log = getDb()
    .select({ taskId: activityLog.taskId })
    .from(activityLog)
    .where(and(eq(activityLog.action, "create"), like(activityLog.detail, `%"clientId":"${clientId}"%`)))
    .get();
  return log ? getTask(log.taskId) : null;
}

/** 担当AIの名前。頭の ai: は付けても付けなくてもよい。空は「名指しなし」 */
const assigneeName = (v: string) => v.trim().replace(/^ai:/, "") || null;

/** 起票したAIを、担当の既定にする。名乗りの無いAIと、タスクを読まないAI(#1716)は、名指しなし(共有プール) */
const creatorAsAssignee = (createdBy: string) =>
  createdBy.startsWith("ai:") && createdBy !== "ai:unknown" && !isTaskless(createdBy.slice(3)) ? createdBy.slice(3) : null;

/** タスクを読まないAI(聞き取りAI など)の名指しを断る(#1716)。24時間誰も拾わず、頼んだ側も気づけなかった */
function assertReadsTasks(assigneeId: string | null) {
  const problem = tasklessError(assigneeId);
  if (problem) throw new ValidationError(problem);
}

export function createTask(
  rawInput: TaskInput,
  actor: Actor,
  opts: { clientId?: string; recurFrom?: string; sourceTaskId?: string; purpose?: string | null } = {}
): Task {
  const input = parseTaskFields(rawInput) as TaskInput;
  if (opts.sourceTaskId) assertCaptureSource(opts.sourceTaskId);
  if (!input.title?.trim()) throw new ValidationError("title is required");
  assertParent(input.parentId, null);
  assertBlockOrder(input.timeBlockStart, input.timeBlockEnd);
  let status = input.status ?? "inbox";
  assertStatus(status);
  // 時間枠を置いて起票したら、予定日はその日にする(タイムラインと一覧の日がずれないように)
  if (input.timeBlockStart) input.scheduledDate = input.timeBlockStart.slice(0, 10);
  assertDateField(input.dueDate, "dueDate");
  assertDateField(input.scheduledDate, "scheduledDate");
  assertRecur(input.recur);
  if (input.assigneeType && !["human", "ai"].includes(input.assigneeType)) {
    throw new ValidationError(`invalid assignee_type: ${input.assigneeType}`);
  }
  // 日課の次の回は、前の回の名指しを写すだけなので断らない(断ると、前の回を完了にできなくなる)
  if (input.assigneeId !== undefined && actor !== SYSTEM_ACTOR) assertReadsTasks(assigneeName(input.assigneeId));
  const run = checkAiRun(input, actor);

  // 他者待ちで起票する時も待ち相手が要る(更新と同じ。相手の無い待ちは人間に何も伝わらない)。
  // 保存は「Todo + 待ち相手」にする(lib/place.ts)
  if (status === WAITING_PLACE) {
    if (!input.waitingFor?.trim()) {
      throw new ValidationError("他者待ちには waitingFor(誰・何を待つか)が要ります。人間を待つ時は ask_human を使ってください");
    }
    status = "todo";
  }
  // AIの完了は complete_task(報告つき)だけ。起票で完了・Archive を作ると、報告も検収も無い仕事が残る
  if ((status === "done" || status === "archived") && actor.startsWith("ai:")) {
    throw new ValidationError(
      "AIは完了・Archive の状態で起票できません。起票してから complete_task で報告をつけて完了してください"
    );
  }
  // 判断待ちは質問(ask_human)でだけ入る。起票で作ると質問ゼロの判断待ちになる
  if (status === "waiting") {
    throw new ValidationError("判断待ちでは起票できません。起票してから ask_human で質問してください");
  }

  const db = getDb();
  const now = nowIso();
  // 状態遷移の副作用(占有・完了の記録)は更新と同じ表で決める。起票は「無」からの遷移として扱う
  const plan = planTransition({
    existing: { status: "", claimedBy: null, claimedAt: null, waitingFor: null, assigneeType: "human" },
    next: { status, waitingFor: input.waitingFor || null },
    actor,
    now,
  });
  const row: TaskRow = {
    id: randomUUID(),
    seq: nextSeq(),
    title: input.title.trim(),
    description: input.description || null,
    status,
    dueDate: input.dueDate || null,
    scheduledDate: input.scheduledDate || null,
    timeBlockStart: input.timeBlockStart || null,
    // 開始の無い終わりは持たない(タイムラインに置けない終わりだけが残った)
    timeBlockEnd: input.timeBlockStart ? input.timeBlockEnd || null : null,
    estimateMin: input.estimateMin ?? null,
    actualMin: input.actualMin ?? null,
    project: input.project || null,
    tags: JSON.stringify(input.tags ?? []),
    priority: input.priority ?? null,
    parentId: input.parentId || null,
    acceptance: input.acceptance || null,
    links: JSON.stringify(input.links ?? []),
    assigneeType: input.assigneeType ?? "human",
    // AI委任でAI自身が起票した場合、担当AIは既定で起票者自身。
    // 人間が起票してAI指定なしならNULL=共有プール(どのAIでも拾える)
    // 空文字を明示した時は名指しなし(共有プール)。省略した時だけ既定値を使う
    assigneeId:
      input.assigneeId !== undefined
        ? assigneeName(input.assigneeId)
        : input.assigneeType === "ai"
          ? creatorAsAssignee(actor)
          : null,
    waitingFor: input.waitingFor || null,
    sortOrder: input.sortOrder ?? null,
    createdBy: actor,
    updatedBy: actor,
    createdAt: now,
    updatedAt: now,
    completedAt: (plan.changes.completedAt as string | undefined) ?? null,
    completedBy: (plan.changes.completedBy as string | undefined) ?? null,
    reviewedAt: null,
    reviewedBy: null,
    reportedAt: null,
    reportedBy: null,
    claimedBy: (plan.changes.claimedBy as string | undefined) ?? null,
    claimedAt: (plan.changes.claimedAt as string | undefined) ?? null,
    recur: input.recur || null,
    recurFrom: opts.recurFrom ?? null,
    aiDigest: null,
    aiDigestAt: null,
    resumeNote: null,
    resumeNoteAt: null,
    resumeNoteBy: null,
    sourceTaskId: opts.sourceTaskId ?? null,
    steps: stepsColumn(input.steps),
    // ピン留め(#705)は、起票では付けない(人間が詳細から付ける)
    pinnedAt: null,
    voiceAt: null,
    // 今日やる(#1477)も、起票では付けない(人間が一覧と詳細から付ける)。毎日の物だけは、下で自動で立てる(#1783)
    todayOn: null,
    todayAt: null,
    todayNo: null,
    todayBy: null,
    todayAuto: null,
    todayPrev: null,
    todaySkip: null,
    talk: null,
    todayNote: null,
    todayStatus: null,
    todayStatusAt: null,
    todayStatusBy: null,
    purpose: opts.purpose ?? null,
    // 作った記録(下の logActivity)が書く物と同じ。返す値にも入れる
    movedAt: now,
    movedBy: actor,
    movedWhat: "作成",
    span: !!input.span,
    aiModel: run.aiModel ?? null,
    aiEffort: run.aiEffort ?? null,
  };
  if ("waitingFor" in plan.changes) row.waitingFor = null;
  db.insert(tasks).values(row).run();
  Object.assign(row, raiseDailyMarks(new Date(), row.id).get(row.id));
  logActivity(row.id, actor, "create", opts.clientId ? { title: row.title, clientId: opts.clientId } : { title: row.title });
  // AI が人間の担当のタスクを足した記録(#1227)。AI の担当は AI 自身の仕事なので残さない
  if (row.assigneeType !== "ai") recordAiChange({ kind: "task_add", actor, taskId: row.id, seq: row.seq, title: row.title, after: taskAddFields(row) });
  if (plan.autoClaimed) {
    // 作業中での起票も「AIが作業中にした」記録を残す。無いと占有が切れた時に Todo へ戻せず、
    // 人間担当なら人間が始めていない作業中が残った
    logActivity(row.id, actor, "status_change", { from: "", to: row.status });
    logActivity(row.id, actor, "claim", { auto: true });
  }
  const api = toApi(row);
  // 待ち相手のある Todo(他者待ち)は着手できないので起こさない
  if (api.assigneeType === "ai" && api.status === "todo" && !isWaitingOn(api)) {
    void dispatchAiTask(api, actor);
  }
  return api;
}

/** 番号と題名だけの、タスクへの参照(#474: 聞き取りの会話に付いたタスクを番号で出す)。消したタスクは返さない */
export interface TaskRef {
  id: string;
  seq: number | null;
  title: string;
  status: string;
}

export function taskRefs(ids: string[]): TaskRef[] {
  const unique = [...new Set(ids)].slice(0, 500);
  if (unique.length === 0) return [];
  return getDb()
    .select({ id: tasks.id, seq: tasks.seq, title: tasks.title, status: tasks.status })
    .from(tasks)
    .where(inArray(tasks.id, unique))
    .all();
}

export function getTask(id: string): Task | null {
  const row = getDb().select().from(tasks).where(eq(tasks.id, id)).get();
  return row ? toApi(row) : null;
}

export function getTaskActivity(id: string, limit = 200) {
  // 巨大タスク(コメント数千件)で詳細画面のペイロード・レンダが破綻しないよう上限を設ける。
  // 全量はexportで取得できる
  return getDb()
    .select()
    .from(activityLog)
    .where(eq(activityLog.taskId, id))
    .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
    .limit(limit)
    .all();
}

/**
 * 作業占有の実効化: 別のAIセッションが占有中のタスクへのAIの書き込み(更新・削除・コメント)は拒否する。
 * 人間と自動処理は常に通す。占有は24時間で自動失効する
 */
/** 別のAIのセッションが作業占有中か(人間はいつでも触れる) */
function heldByOtherAi(existing: TaskRow, actor: Actor): boolean {
  return actor.startsWith("ai:") && !!existing.claimedBy && existing.claimedBy !== actor && claimActive(existing);
}

function assertNotHeldByOther(existing: TaskRow, actor: Actor, op: "update" | "comment" = "update") {
  if (heldByOtherAi(existing, actor)) {
    throw new ValidationError(
      op === "comment"
        ? `このタスクは ${existing.claimedBy} が作業占有中のため、他のセッションはコメントを書けません。占有が外れるまで待ってください(占有は24時間で自動失効)`
        : `このタスクは ${existing.claimedBy} が作業占有中です。着手しないでください(占有は24時間で自動失効)`
    );
  }
}

/** 未回答の質問を出したセッション(判断待ちを誰が持っているか) */
function openQuestionAskers(taskId: string): string[] {
  return getDb()
    .select({ askedBy: questions.askedBy })
    .from(questions)
    .where(and(eq(questions.taskId, taskId), isNull(questions.answeredAt)))
    .all()
    .map((q) => q.askedBy);
}

/**
 * 中身の分からない仮の題名か。「あとでよむ」「あとで読んでおいて」などの決まった言い方と、URLだけの題名。
 * 人間が中身を見ずに投げ込む題名なので、AIが中身を読んでから付け直してよい(#111・#114)
 */
export function isPlaceholderTitle(title: string): boolean {
  const t = title.normalize("NFKC").trim();
  if (/^https?:\/\/\S+$/u.test(t)) return true;
  const core = t.replace(/[\s、。,.!?！？・…ー〜~「」『』()（）【】\[\]]/gu, "");
  return /^(これ|これを)?(あとで|後で|あと)(よむ|読む|よんで|読んで|みる|見る|みて|見て|チェック|確認)(おいて|おく|ね|おいてね|ください)?$/u.test(core) ||
    /^(よんで|読んで|みて|見て)おいて$/u.test(core);
}

/**
 * AIの更新で、人間の判断を上書きしない(DESIGN.md §6)。
 * - 人間が書いたタイトル・受け入れ条件は変えない(自分で条件を緩めてから完了できてしまう)
 * - 着手・完了は Todo・作業中からだけ(Inbox・Backlog・他者待ちは「今はやらない・相手を待つ」という人間の判断)
 * - 判断待ちの間は、質問した本人以外は状態を動かさない(他人の質問を取り下げてしまう)。待ち相手の「質問: …」も書き換えない
 */
function assertAiMayUpdate(existing: TaskRow, patch: Partial<TaskInput>, actor: Actor, opts: { allowWaiting?: boolean }) {
  if (
    patch.title !== undefined &&
    patch.title.trim() !== existing.title &&
    humanOwns(existing, "title") &&
    // 中身の分からない仮の題名(「あとでよむ」・URLだけ)は、AIが中身から付け直してよい(一覧で中身が分からなかった)
    !isPlaceholderTitle(existing.title)
  ) {
    throw new ValidationError("人間が書いたタイトルは変えられません。変えたい時は、complete_task の title_idea に新しい題名の案を付けてください(人間が1回押すと直ります)");
  }
  // 受け入れ条件と繰り返しは、人間が報告を判断する基準。AIが自分で決めると、基準を緩めて報告できる
  if (patch.acceptance !== undefined && (patch.acceptance || "") !== (existing.acceptance ?? "") && humanOwns(existing, "acceptance")) {
    throw new ValidationError("受け入れ条件は人間が決めます。足したい・変えたい時は ask_human で提案してください");
  }
  if (patch.recur !== undefined && (patch.recur || "") !== (existing.recur ?? "") && humanOwns(existing, "recur")) {
    throw new ValidationError("繰り返しは人間が決めます。変えたい時は ask_human で提案してください");
  }
  // 相談・調査・取り込みのタグは、人間の頼み方を表す。AIが付けると、人間が頼んだ相談のように見える(#208 のレビュー)
  if (patch.tags !== undefined) {
    const before = new Set(parseTags(existing.tags));
    const added = patch.tags.filter((t) => (CONSULT_TAGS as readonly string[]).includes(t) && !before.has(t));
    if (added.length > 0) {
      throw new ValidationError(`「${added.join("・")}」のタグは人間が付けます(人間の頼み方を表すタグのため)`);
    }
  }
  // 判断待ちの持ち主の確認を、着手元の確認より先に行う(他人の質問中は、その理由で断る)
  if (existing.status === "waiting" && !opts.allowWaiting) {
    const askers = openQuestionAskers(existing.id);
    // 質問者以外は状態に限らず何も変えない(名指しや予定日を変えると、回答が誰の欄にも届かなくなった)。
    // 補足は add_comment で書ける
    if (askers.some((a) => a !== actor) && Object.keys(patch).length > 0) {
      throw new ValidationError("他のセッションの質問に回答が付くまで、このタスクの状態や欄は動かせません(補足は add_comment)");
    }
    if (patch.waitingFor !== undefined && (patch.status === undefined || patch.status === "waiting")) {
      throw new ValidationError("判断待ちの間は待ち相手を変えられません(質問は ask_human で出す)");
    }
  }
  // 人間がテーマのページで計画に入れた・外したタスク(#752)は、AIが計画の出入り(題名の頭の【名前】と親)を書き換えない
  if (patch.title !== undefined || patch.parentId !== undefined) {
    const pinned = planPinOf(existing.id);
    const labelChanged = patch.title !== undefined && planLabel(patch.title) !== planLabel(existing.title);
    const parentChanged = patch.parentId !== undefined && (patch.parentId || null) !== (existing.parentId ?? null);
    if (pinned && (labelChanged || parentChanged)) {
      throw new ValidationError("このタスクの計画は、人間がテーマのページで手で直しました。題名の頭の【名前】と親は変えられません(変えたい時は ask_human で提案してください)");
    }
  }
  // 報告待ち(#459)は人間が選ぶまで、AIは状態も欄も動かさない(報告と違う中身を人間が選ぶことになる)。
  // ただし、報告したAI(と受付の親)は、説明と手順の欄だけ直せる(#876)。報告の後にコメントで届いた日時・場所を、
  // 説明に写せなかった(#684)。人間はタスクを開くと、まず説明を読む。状態・担当・期限・受け入れ条件は動かさない
  if (isReportPending(existing) && Object.keys(patch).length > 0) {
    const copyOnly =
      reportedByMine(existing.reportedBy, actor) &&
      Object.keys(patch).every((k) => (REPORT_PENDING_EDITABLE as readonly string[]).includes(k));
    if (!copyOnly) throw new ValidationError(REPORT_PENDING_MESSAGE);
  }
  // 検収済み(人間の承認・自動承認・差し戻しの引き継ぎ)の完了を、AIは戻さない。戻すと承認の記録が消える
  if (
    ["done", "archived"].includes(existing.status) &&
    existing.reviewedAt &&
    patch.status !== undefined &&
    patch.status !== existing.status
  ) {
    throw new ValidationError("検収済みの完了はAIからは戻せません。やり直しが要る時は add_comment か ask_human で人間に頼んでください");
  }
  // 他のセッションの完了(未検収)は戻さない。戻すと完了者が消え、検収キューから黙って消えた
  if (
    ["done", "archived"].includes(existing.status) &&
    !existing.reviewedAt &&
    existing.completedBy !== actor &&
    patch.status !== undefined &&
    patch.status !== existing.status
  ) {
    throw new ValidationError(
      !existing.completedBy?.startsWith("ai:")
        ? "人間が完了・片付けたタスクです。やり直しが要る時は add_comment で人間に頼んでください"
        : "他のセッションの完了は検収待ちです。やり直しが要る時は add_comment で人間に頼んでください"
    );
  }
  // 自分の質問だけが残る判断待ちからは、取り下げて作業へ戻れる(取り下げは updateTask が質問前の置き場へ戻す)
  const ownQuestionOnly =
    existing.status === "waiting" && (() => {
      const askers = openQuestionAskers(existing.id);
      return askers.length > 0 && askers.every((a) => a === actor);
    })();
  if (
    (patch.status === "doing" || patch.status === "done") &&
    patch.status !== existing.status &&
    // 待ち相手のある Todo は他者待ちとして扱う(lib/place.ts)
    !["todo", "doing"].includes(placeOf(existing)) &&
    !(ownQuestionOnly && patch.status === "doing")
  ) {
    // 状況ごとに次の一手を案内する(一律に「人間を待って」と返すと、AIが行き止まりと誤解した)
    throw new ValidationError(
      ownQuestionOnly
        ? "自分の質問が未回答です。回答を待つか、update_task で status=todo(または doing)にして質問を取り下げてから完了してください"
        : existing.status === "done" || existing.status === "archived"
          ? "完了済みです。やり直す時は update_task で status=todo に戻してから着手してください"
          : humanOwns(existing, "status")
            ? `${STATUS_NAME[placeOf(existing)] ?? existing.status}のタスクには着手・完了できません。人間が Todo に出すまで待ってください。作業した内容は add_comment で残してください(質問は ask_human)`
            : `${STATUS_NAME[placeOf(existing)] ?? existing.status}のタスクには着手・完了できません。自分の起票なので、update_task で status=todo にしてから着手してください`
    );
  }
  // 人間が決めた置き場(Inbox・Backlog・他者待ち)と担当は、AIが出し入れしない。
  // Todo へ出してから着手すると「Inbox・Backlog・他者待ちから着手しない」を1手で迂回でき、
  // 逆に Backlog+先の予定日へ落とすと停滞にも出ず誰も気づかなかった
  // 他者待ちは「Todo + 待ち相手」で持つので、置き場は status と待ち相手から決める(lib/place.ts)
  const HUMAN_PLACES = ["inbox", "backlog", WAITING_PLACE];
  const fromPlace = placeOf(existing);
  const nextStatus = patch.status ?? existing.status;
  const nextWho =
    patch.waitingFor !== undefined
      ? patch.waitingFor
      : nextStatus !== existing.status && ["inbox", "backlog", "todo", "doing"].includes(nextStatus)
        ? null
        : existing.waitingFor;
  const toPlace = nextStatus === WAITING_PLACE ? WAITING_PLACE : placeOf({ status: nextStatus, waitingFor: nextWho });
  if (
    toPlace !== fromPlace &&
    (HUMAN_PLACES.includes(fromPlace) || HUMAN_PLACES.includes(toPlace)) &&
    // 質問(判断待ちへ)は ask_human の入口なので通す。回答後は台帳が質問前の置き場へ戻す
    !opts.allowWaiting &&
    humanOwns(existing, "status")
  ) {
    throw new ValidationError(
      `人間のタスクは ${STATUS_NAME[fromPlace] ?? fromPlace} から ${STATUS_NAME[toPlace] ?? toPlace} へ動かせません。置き場を変えたい時は ask_human で提案してください(人間を待つ時も ask_human)`
    );
  }
  const assigneeChanged =
    (patch.assigneeType !== undefined && patch.assigneeType !== existing.assigneeType) ||
    (patch.assigneeId !== undefined && assigneeName(patch.assigneeId) !== existing.assigneeId);
  if (assigneeChanged && humanOwns(existing, "assignee")) {
    throw new ValidationError(`人間が決めた担当は変えられません。担当を変えたい時は ask_human で提案してください(人間に戻す時は options に「${TAKE_BACK_OPTION}」を入れる。人間が選ぶと台帳が担当を人間に戻します)`);
  }
  // AIが他者待ちへ置く時は、誰(何)を待つかを必ず書く(相手の無い待ちは人間に何も伝わらない)
  // 判断待ちの「質問: …」は相手ではない(数えると、直後に消えて相手の無い他者待ちになった)
  const currentWho = existing.status === "waiting" ? null : existing.waitingFor;
  if (patch.status === WAITING_PLACE && fromPlace !== WAITING_PLACE && !(patch.waitingFor ?? currentWho)?.trim()) {
    throw new ValidationError("他者待ちには waitingFor(誰・何を待つか)が要ります。人間を待つ時は ask_human を使ってください");
  }
}

/** 繰り返しの次回分は system が作るので、起票者は元の回まで辿って決める */
function originCreator(row: TaskRow): string {
  const db = getDb();
  let cur: TaskRow | undefined = row;
  for (let i = 0; i < 500 && cur?.recurFrom; i++) {
    const parent = db.select().from(tasks).where(eq(tasks.id, cur.recurFrom)).get();
    if (!parent) break;
    cur = parent;
  }
  return cur?.createdBy ?? row.createdBy;
}

/**
 * その欄を人間が書いたか。人間の起票(繰り返しは元の回の起票者)か、人間がその欄を更新した記録があれば人間の物。
 * AIの起票でも、人間が直したタイトル・書き足した受け入れ条件はAIに戻させない
 */
/** AI が題名を直してよいか(#1743)。人間が書いた・人間が直した題名は、案だけを出す */
export function aiMayRename(id: string): boolean {
  const row = getDb().select().from(tasks).where(eq(tasks.id, id)).get();
  return !!row && !humanOwns(row, "title");
}

function humanOwns(row: TaskRow, field: "title" | "acceptance" | "recur" | "status" | "assignee"): boolean {
  if (originCreator(row) === "human") return true;
  if (field === "status") {
    return !!getDb()
      .select({ id: activityLog.id })
      .from(activityLog)
      // 回答・差し戻しで台帳が動かした記録(reason つき)は、人間が置き場を決めた物に数えない
      .where(
        and(
          eq(activityLog.taskId, row.id),
          eq(activityLog.actor, "human"),
          eq(activityLog.action, "status_change"),
          // 差し戻しは人間の判断として数える(数えないと、差し戻された自作をAIが Backlog へ逃がせた)
          notLike(activityLog.detail, '%"reason":"answer"%')
        )
      )
      .get();
  }
  if (field === "assignee") return humanOwns(row, "assigneeType" as never) || humanOwns(row, "assigneeId" as never);
  return !!getDb()
    .select({ id: activityLog.id })
    .from(activityLog)
    .where(
      and(
        eq(activityLog.taskId, row.id),
        eq(activityLog.actor, "human"),
        eq(activityLog.action, "update"),
        like(activityLog.detail, `%"${field}":%`)
      )
    )
    .get();
}

const STATUS_NAME: Record<string, string> = {
  todo: "Todo",
  doing: "作業中",
  inbox: "Inbox",
  backlog: "Backlog",
  waiting: "判断待ち",
  waiting_ext: "他者待ち",
  done: "完了",
  archived: "Archive",
};

export function updateTask(
  id: string,
  rawPatch: Partial<TaskInput>,
  actor: Actor,
  // reason: 回答・差し戻しによる自動の移動の印。人間が置き場を決めた記録(humanOwns)と区別する
  // sent: 人間が送った文(#1792)の作業を、AI が始めた。担当と状態を変えてよいかは claimTask が確かめてある
  // talk: 完了した後のやり取り(#1816)で動かした。完了の記録は控える(lib/talk.ts)
  // undoOf: 取り消した記録の番号(revertStatus が渡す)
  opts: { allowWaiting?: boolean; reason?: "answer" | "reject" | "takeover" | "undo" | "sent" | "talk"; undoOf?: number } = {}
): Task | null {
  const db = getDb();
  let found = db.select().from(tasks).where(eq(tasks.id, id)).get();
  // 送った文(#1792)の作業を、claim_task を呼ばずに「作業中」にして始めた時も、claim と同じに担当を変える
  if (found && rawPatch.status === "doing" && !opts.reason && !isReportPending(found) && !heldByOtherAi(found, actor) && sentCall(toApi(found), actor)) {
    claimTask(id, actor);
    found = db.select().from(tasks).where(eq(tasks.id, id)).get();
  }
  const existing = found;
  if (!existing) return null;
  const patch = parseTaskFields(rawPatch);
  // 前から名指しになっている物は、ほかの欄を直せるようにそのまま通す
  if (patch.assigneeId !== undefined && actor !== SYSTEM_ACTOR && assigneeName(patch.assigneeId) !== existing.assigneeId) assertReadsTasks(assigneeName(patch.assigneeId));
  // AI のモデルと effort(#1061)。決めるのは人間だけ。書き込みの前に確かめる
  const run = checkAiRun(patch, actor);
  // 人間が自分で作業中にしたタスクから手伝いのAIが status=todo で手を引く時は、占有だけ外す
  // (人間の作業中が Todo に落ちていた)
  const releaseFromHumanDoing =
    actor.startsWith("ai:") &&
    patch.status === "todo" &&
    existing.status === "doing" &&
    existing.assigneeType !== "ai" &&
    existing.claimedBy === actor &&
    lastDoing(id)?.actor === "human";
  if (releaseFromHumanDoing) delete patch.status;
  alignBlockWithSchedule(patch, existing);
  // 予定日を締切より後へ動かしたら、締切も揃える(#1021。人間の操作だけ)。揃えた事は定型の記録に残す(一覧の移動と同じ文)
  const dueFollowed = followDueToSchedule(patch, existing, actor);
  // 作業中は「いま手を動かしている」だけを表す。予定日を今日より先へ動かしたら作業中を解き、Todo に戻す(#275)。
  // #108 は作業中のまま予定日だけ延ばされ、止まった作業の知らせにも出ずに10日残った。
  // 同じ更新で status を指定した時は、その指定に従う
  // 報告待ち(#459)は人間が選ぶまで作業中のまま。予定日を動かしても報告は消さない
  const deferring =
    patch.status === undefined &&
    existing.status === "doing" &&
    !isReportPending(existing) &&
    !!patch.scheduledDate &&
    patch.scheduledDate !== existing.scheduledDate &&
    patch.scheduledDate > todayStr();
  if (deferring) patch.status = "todo";
  // 待ち相手のある Todo(他者待ち)に status=todo を送るのは、他者待ちから Todo へ出す操作。
  // 以前の waiting_ext → todo と同じく待ち相手を消す(消さないとAIは案内どおりに Todo へ出せない)
  if (patch.status === "todo" && placeOf(existing) === WAITING_PLACE && patch.waitingFor === undefined) {
    patch.waitingFor = "";
  }
  if (patch.parentId) assertParent(patch.parentId, id);
  assertBlockOrder(
    patch.timeBlockStart !== undefined ? patch.timeBlockStart : existing.timeBlockStart,
    patch.timeBlockEnd !== undefined ? patch.timeBlockEnd : existing.timeBlockEnd
  );

  assertNotHeldByOther(existing, actor);
  // 判断待ちは「未回答の質問がある」状態。入口は質問(askQuestion)と、質問の残る取り消しだけにする。
  // 手で判断待ちにすると質問ゼロの判断待ちになり、AI委任なら誰の欄にも出なくなる
  if (patch.status === "waiting" && existing.status !== "waiting" && !opts.allowWaiting) {
    throw new ValidationError("判断待ちには質問(ask_human)でだけ移れます");
  }
  // AIは Archive にしない。報告も検収も無いまま仕事を片付けられてしまう(完了は complete_task だけ)
  if (actor.startsWith("ai:") && patch.status === "archived" && existing.status !== "archived") {
    throw new ValidationError("AIはタスクを Archive にできません。不要と思う時は ask_human で options に「Archive する」「続ける」を入れて聞いてください(人間が「Archive する」を選ぶと台帳が片付けます)(add_comment は人間に通知されず、他のセッションにも出続けます)");
  }
  // AIの完了は complete_task(報告つき)だけ。報告では作業中のまま人間を待つ(#459)。
  // ここで完了にすると、報告も人間の判断も無い完了になる
  if (actor.startsWith("ai:") && patch.status === "done" && existing.status !== "done") {
    throw new ValidationError("完了は complete_task(report必須)を使ってください");
  }
  if (actor.startsWith("ai:") && opts.reason !== "sent" && opts.reason !== "talk") assertAiMayUpdate(existing, patch, actor, opts);
  // 報告待ち(#459)を状態の選択で開いた置き場(Inbox・Backlog・Todo・他者待ち)へ動かさない(29回目)。
  // 動かすと報告の印が黙って消え、判断の記録も残らなかった。AIには理由も印も無いふつうの依頼として届き、作業をやり直した。
  // 選ぶのは報告の4択(完了にする・続けて依頼する・自分で続ける・取り下げる)で、それぞれ reason を付けて通る。
  // 完了・Archive は「完了にする」「取り下げる」と同じ扱いで、lib/transitions.ts が判断を記録する
  if (
    actor === "human" &&
    !opts.reason &&
    isReportPending(existing) &&
    patch.status !== undefined &&
    ["inbox", "backlog", "todo"].includes(patch.status)
  ) {
    throw new ValidationError(
      "AIの報告が選ばれるのを待っています。状態を変える前に、報告で「完了にする・続けて依頼する・自分で続ける・取り下げる」から選んでください(AI画面か詳細の報告の欄)"
    );
  }
  let restoreHumanDoing = false;
  // 取り下げる質問者が、質問した時に占有していたか
  let withdrawerHeldClaim = false;
  // 人間の Todo を手伝う質問を取り下げた時に、質問者の占有を戻す
  let keepTodoClaim = false;
  // AIが自分の質問を取り下げて Todo・作業中へ戻す時は、質問前の置き場(他者待ち・Backlog・Inbox)へ戻す。
  // 回答で戻るのと同じにする(取り下げだけ待ち相手が消えて、人間の Todo に紛れ込んでいた)
  if (
    actor.startsWith("ai:") &&
    existing.status === "waiting" &&
    (patch.status === "todo" || patch.status === "doing") &&
    !opts.allowWaiting
  ) {
    const first = db
      .select()
      .from(questions)
      .where(and(eq(questions.taskId, id), isNull(questions.answeredAt)))
      .orderBy(asc(questions.createdAt), asc(questions.id))
      .get();
    if (first?.prevStatus && ["waiting_ext", "backlog", "inbox"].includes(first.prevStatus)) {
      patch.status = first.prevStatus as TaskStatus;
      if (first.prevStatus === "waiting_ext") patch.waitingFor = first.prevWaitingFor ?? "";
    } else if (first?.prevStatus === "doing" && existing.assigneeType !== "ai") {
      // 人間担当の作業中への質問の取り下げは、人間の作業中へ戻す(回答で戻るのと同じ。AIの占有は付けない)
      patch.status = "doing";
      restoreHumanDoing = true;
      withdrawerHeldClaim = first.askedBy === actor && first.prevClaimedBy === actor;
    } else if (
      !first?.prevStatus &&
      patch.status === "todo" &&
      existing.assigneeType !== "ai" &&
      first?.askedBy === actor &&
      first.prevClaimedBy === actor
    ) {
      // 人間の Todo を claim して手伝う質問の取り下げは、回答で戻る時と同じく占有も戻す
      keepTodoClaim = true;
    }
  }

  // 未回答の質問を残したままAIが完了すると、人間の🔔に答えようのない質問が残る。
  // 取り下げはAIが status=todo 等へ戻すと自動で行う(下の取り下げ処理)
  if (
    actor.startsWith("ai:") &&
    patch.status === "done" &&
    existing.status !== "done" &&
    countOpenQuestions(id) > 0
  ) {
    throw new ValidationError(
      "未回答の質問があります。回答を待つか、update_task で status=todo に戻して質問を取り下げてから完了してください"
    );
  }

  const changes: Record<string, unknown> = {};
  const diff: Record<string, unknown> = {};

  const assign = (column: keyof TaskRow, value: unknown) => {
    changes[column] = value;
    diff[column] = value;
  };

  if (patch.title !== undefined) {
    if (!patch.title.trim()) throw new ValidationError("title cannot be empty");
    assign("title", patch.title.trim());
  }
  if (patch.description !== undefined) assign("description", patch.description || null);
  if (patch.dueDate !== undefined) {
    assertDateField(patch.dueDate || undefined, "dueDate");
    assign("dueDate", patch.dueDate || null);
  }
  if (patch.scheduledDate !== undefined) {
    assertDateField(patch.scheduledDate || undefined, "scheduledDate");
    assign("scheduledDate", patch.scheduledDate || null);
  }
  if (patch.timeBlockStart !== undefined) assign("timeBlockStart", patch.timeBlockStart || null);
  if (patch.timeBlockEnd !== undefined) assign("timeBlockEnd", patch.timeBlockEnd || null);
  if (patch.estimateMin !== undefined) assign("estimateMin", patch.estimateMin ?? null);
  syncEstimateWithBlock(patch, existing, changes, assign);
  if (patch.actualMin !== undefined) assign("actualMin", patch.actualMin ?? null);
  if (patch.project !== undefined) assign("project", patch.project || null);
  if (patch.tags !== undefined) assign("tags", JSON.stringify(patch.tags ?? []));
  if (patch.priority !== undefined) assign("priority", patch.priority ?? null);
  if (patch.parentId !== undefined) assign("parentId", patch.parentId || null);
  if (patch.acceptance !== undefined) assign("acceptance", patch.acceptance || null);
  if (patch.links !== undefined) assign("links", JSON.stringify(patch.links ?? []));
  if (patch.steps !== undefined) assign("steps", stepsColumn(patch.steps));
  if (patch.span !== undefined) assign("span", !!patch.span);
  if (run.aiModel !== undefined) assign("aiModel", run.aiModel);
  if (run.aiEffort !== undefined) assign("aiEffort", run.aiEffort);
  if (patch.waitingFor !== undefined) assign("waitingFor", patch.waitingFor || null);
  if (patch.sortOrder !== undefined) assign("sortOrder", patch.sortOrder ?? null);
  if (patch.recur !== undefined) {
    assertRecur(patch.recur || undefined);
    assign("recur", patch.recur || null);
  }
  if (patch.assigneeType !== undefined) {
    if (!["human", "ai"].includes(patch.assigneeType)) {
      throw new ValidationError(`invalid assignee_type: ${patch.assigneeType}`);
    }
    assign("assigneeType", patch.assigneeType);
    if (patch.assigneeType === "human" && patch.assigneeId === undefined) {
      // 人間担当に戻ったら担当AI指定も外す
      assign("assigneeId", null);
    }
  }
  if (patch.assigneeId !== undefined) {
    assign("assigneeId", assigneeName(patch.assigneeId));
  }
  // 人間担当→AI担当に切り替えたとき担当AIが空なら、起票したAIを既定にする。
  // (AIが人間宛に出した日課カードを「AIに戻す」操作で共有プールへ落ちるのを防ぐ。
  //  人間が起票したタスクは従来どおりNULL=共有プールのまま)
  if (
    patch.assigneeType === "ai" &&
    existing.assigneeType !== "ai" &&
    // 空文字を明示した時は名指しなし(共有プール)。起票と同じく、省略した時だけ既定値を使う
    patch.assigneeId === undefined &&
    !existing.assigneeId &&
    creatorAsAssignee(existing.createdBy)
  ) {
    assign("assigneeId", creatorAsAssignee(existing.createdBy));
  }

  // 状態遷移の副作用(完了の記録・占有・質問の後始末など)は lib/transitions.ts で一元的に決める
  if (patch.status !== undefined) assertStatus(patch.status);
  if (patch.status !== undefined && patch.status !== existing.status) {
    assign("status", patch.status);
  }
  // 他者待ちは「Todo + 待ち相手」で保存する(lib/place.ts)。
  // 判断待ちから他者待ちへ手で戻した時は、質問前の待ち相手を戻す(「質問: …」を消すだけだと相手が消える)
  if (changes["status"] === WAITING_PLACE) {
    let who = patch.waitingFor;
    if (who === undefined && existing.waitingFor?.startsWith("質問:")) {
      const asked = db
        .select({ prevWaitingFor: questions.prevWaitingFor })
        .from(questions)
        // 今回の判断待ちの質問(未回答)だけを見る。前のサイクルの回答済みの質問の相手を戻さない
        .where(and(eq(questions.taskId, id), eq(questions.prevStatus, WAITING_PLACE), isNull(questions.answeredAt)))
        .orderBy(desc(questions.createdAt), desc(questions.id))
        .get();
      who = asked?.prevWaitingFor ?? undefined;
    } else if (who === undefined) {
      who = existing.waitingFor ?? undefined;
    }
    if (!who?.trim()) {
      // 待ち相手の分からない他者待ちは作らない。回答で戻る時など相手が残っていない時は、ただの Todo にする
      if (!opts.reason && !opts.allowWaiting) {
        throw new ValidationError("他者待ちには waitingFor(誰・何を待つか)が要ります。人間を待つ時は ask_human を使ってください");
      }
      who = "";
    }
    if (existing.status === "todo") {
      delete changes["status"];
      delete diff["status"];
    } else assign("status", "todo");
    patch.status = "todo";
    patch.waitingFor = who;
    assign("waitingFor", who || null);
  }
  const plan = planTransition({
    existing: { ...existing, talk: readTalk(existing.talk) },
    talking: opts.reason === "talk",
    next: {
      // 今と同じ状態でも渡す(AIが作業中を宣言したら、既に作業中でも占有する)
      status: patch.status,
      waitingFor: "waitingFor" in changes ? (changes["waitingFor"] as string | null) : undefined,
      assigneeType: changes["assigneeType"] as string | undefined,
    },
    actor,
    now: nowIso(),
  });
  // 質問した自分が作業中にしていた物なら、占有も戻して作業を続ける(外すと宙に浮いた)
  if (restoreHumanDoing && plan.autoClaimed && !withdrawerHeldClaim && lastDoingBy(id) !== actor) {
    delete plan.changes.claimedBy;
    delete plan.changes.claimedAt;
    plan.autoClaimed = false;
  }
  if (keepTodoClaim) {
    plan.changes.claimedBy = actor;
    plan.changes.claimedAt = plan.changes.claimedAt ?? nowIso();
  }
  // 占有したまま着手していない Todo を、AIが status=todo で返したら占有を外す(手を引いた)。
  // 状態が同じなので外れず、24時間誰も拾えなかった
  const unclaiming =
    releaseFromHumanDoing ||
    (actor.startsWith("ai:") && patch.status === "todo" && existing.status === "todo" && existing.claimedBy === actor);
  if (unclaiming) {
    plan.changes.claimedBy = null;
    plan.changes.claimedAt = null;
  }
  Object.assign(changes, plan.changes);
  for (const k of plan.logged) diff[k] = plan.changes[k];
  const { statusChanged, autoClaimed } = plan;

  // 値の変わらない欄は書かない。何も変わらなければ更新者・更新日時も動かさない
  // (同じ値の再送で「AIが触った」扱いになり、回答が受け取り済みに見えた)
  for (const k of Object.keys(changes)) {
    if ((existing as Record<string, unknown>)[k] === changes[k]) delete changes[k];
  }
  if (Object.keys(changes).length === 0) return toApi(existing);
  // 占有の延長だけなら、更新者・更新日時は動かさない
  // 手を引いただけ(占有を外しただけ)の更新も同じ。更新日時が進むと、名指しの24時間の起点が毎回やり直しになった
  const claimOnly = Object.keys(changes).every((k) => k === "claimedAt" || (unclaiming && k === "claimedBy"));
  if (!claimOnly) {
    changes["updatedBy"] = actor;
    changes["updatedAt"] = nowIso();
  }
  db.update(tasks).set(changes).where(eq(tasks.id, id)).run();
  // AI が人間の担当のタスクを変えた記録(#1227)。変えた欄だけ、前と後を書く時に残す。
  // 質問・回答・差し戻しで台帳が動かした物(opts)と、AI の作業の出入り(作業中にした・自分の作業から手を引いた)の状態は載せない
  if (actor.startsWith("ai:") && existing.assigneeType !== "ai" && !opts.reason && !opts.allowWaiting) {
    const claimMove = changes.status === "doing" || (existing.status === "doing" && existing.claimedBy === actor);
    const aiDiff = taskChangeDiff(existing as Record<string, unknown>, changes, claimMove);
    if (aiDiff) {
      const title = typeof changes.title === "string" ? changes.title : existing.title;
      recordAiChange({ kind: "task_change", actor, taskId: id, seq: existing.seq, title, ...aiDiff });
    }
  }

  if (statusChanged) {
    // 取り下げで人間の作業中へ戻した記録には理由を付ける。付けないと「AIが作業中にした」記録に見え、
    // 占有切れで人間の作業中が Todo に落ちた(回答で戻した時と同じ扱いにする)
    const reason = opts.reason ?? (restoreHumanDoing ? "withdraw" : deferring ? "defer" : undefined);
    // 報告待ちを閉じた移動には、報告したAIを残す(人間が完了にしても、AIの作業の完了として読めるように。#459)
    logActivity(id, actor, "status_change", {
      from: existing.status,
      to: patch.status,
      ...(reason ? { reason } : {}),
      ...(plan.after.reportClosed && existing.reportedBy ? { reportedBy: existing.reportedBy } : {}),
      // 話をしただけの物を閉じた(#1816)。取り消すと、話の途中へ戻す
      ...(existing.talk && patch.status && ["done", "archived"].includes(patch.status) ? { talk: true } : {}),
      ...(opts.undoOf ? { undoOf: opts.undoOf } : {}),
    });
  }
  if (autoClaimed) {
    // 誰が占有したかを履歴で追えるようにする(claim_task と同じ記録)
    logActivity(id, actor, "claim", { auto: true });
  }
  // 手を引いた記録を残す(履歴に claim だけが残り、手を引いたことが人間に見えなかった。着手の区切りにもする)
  if (unclaiming && changes.claimedBy === null) logActivity(id, actor, "unclaim", {});
  // AIが仮の題名(「あとでよむ」など)を付け直した時は、元の題名を履歴に見える形で残す
  if (actor.startsWith("ai:") && typeof diff.title === "string" && diff.title !== existing.title && isPlaceholderTitle(existing.title)) {
    logActivity(id, SYSTEM_ACTOR, "comment", { kind: "note", text: `✏️ ${actor.replace(/^ai:/, "AI ")} が題名を「${existing.title}」から付け直した` });
  }
  const nonStatusDiff = { ...diff };
  delete nonStatusDiff["status"];
  // 値の変わらない欄は記録しない(届いていない変更の取り消しで、中身の無い更新の記録が残っていた)
  for (const [k, v] of Object.entries(nonStatusDiff)) {
    if ((existing as Record<string, unknown>)[k] === v) delete nonStatusDiff[k];
  }
  // タイムブロックのドラッグ移動・並び替えだけの更新は履歴に残さない
  // (🔔がドラッグ1回ごとのノイズで埋まるのを防ぐ)
  const noiseOnly = Object.keys(nonStatusDiff).every((k) =>
    ["timeBlockStart", "timeBlockEnd", "sortOrder"].includes(k)
  );
  // 回答で台帳が動かした欄(待ち相手の付け替え)は、人間が書き換えた記録に残さない
  if (Object.keys(nonStatusDiff).length > 0 && !noiseOnly && opts.reason !== "answer") {
    logUpdate(id, actor, opts.reason === "sent" ? { ...nonStatusDiff, sent: true } : nonStatusDiff);
  }

  let updated = db.select().from(tasks).where(eq(tasks.id, id)).get();
  // #1021: 予定に合わせて締切を動かした事を残す(一覧の移動 rescheduleTask と同じ文)
  if (updated && dueFollowed && updated.dueDate !== existing.dueDate) {
    addNote(id, `📅 予定を動かしたため締切を ${updated.dueDate!.slice(5).replace("-", "/")} に変更`, actor);
  }
  // 前提が終わったら、待っていたAI委任を起こす(最後の前提が解けた物だけ。判定は dispatchAiTask)
  // 完了した後のやり取り(#1816)を閉じただけの物は、前から終わっている
  if (updated && ["done", "archived"].includes(updated.status) && !["done", "archived"].includes(existing.status) && !existing.talk) {
    dispatchDependents(id, actor);
  }
  // 報告待ちを人間が閉じた(完了にする・取り下げる)。どの操作(検収の欄・チェック・置き場の選択)からでも同じ記録を残す(#459)
  // 繰り返しの差し戻しの引き継ぎで閉じた回は、差し戻しとして記録する(reviewTask が残す)
  if (updated && plan.after.reportClosed && opts.reason !== "reject") {
    // 話への答えを閉じた物(#1816)は、報告を選んだ数に入れない(同じ仕事を2回数える)
    logActivity(id, actor, "review", { result: plan.after.reportClosed, ...(existing.talk ? { talk: true } : {}) });
    // クローンの下書き(#1261)を閉じる。報告の欄でも、行のチェック・置き場の選択でも同じ(reviewTask もここを通る)
    if (actor === "human" && existing.reportedAt) {
      resolveReportDraft(id, existing.reportedAt, plan.after.reportClosed, undefined, null, nowIso());
    }
  }
  // 日課の次の回は、完了した時に作る。AIの報告では作らず、人間が「完了にする」を選んだ時に作る(#459)。
  // 報告を「取り下げる」時も作る(この回を取り下げても、日課は続ける)
  if (updated && (plan.after.completed || (plan.after.reportClosed === "withdraw" && !existing.talk))) {
    spawnNextRecurrence(updated);
  }
  if (updated && plan.after.reopened) {
    removeUntouchedNextRecurrence(existing);
  }
  // 判断待ちから手で動かしたら、未回答の質問は取り下げる(バッジだけ残る孤児を作らない)。
  // 人間が手で動かした場合も、AIが自分の質問を取り下げる場合も同じ扱い。
  // 人間が完了にした場合も残った質問は意味を失う。回答経由の復帰は先に回答済みになるので何も起きない
  if (updated && plan.after.withdrawQuestions) {
    const open = db
      .select()
      .from(questions)
      .where(and(eq(questions.taskId, id), sql`${questions.answeredAt} IS NULL`))
      .all();
    if (open.length > 0) {
      db.update(questions)
        .set({
          answer: actor.startsWith("ai:") ? "(取り下げ: AIが質問を取り下げた)" : "(取り下げ: 状態を手で変更)",
          answeredBy: actor,
          answeredAt: nowIso(),
        })
        .where(and(eq(questions.taskId, id), sql`${questions.answeredAt} IS NULL`))
        .run();
      logActivity(id, actor, "comment", {
        kind: "withdraw",
        text: actor.startsWith("ai:")
          ? `💬 回答: (取り下げ) AIが状態を ${patch.status} に戻し、未回答の質問${open.length}件を取り下げた`
          : `💬 回答: (取り下げ) 状態を手で ${patch.status} に変えたため、未回答の質問${open.length}件を閉じた`,
      });
    }
  }
  // 繰り返しを止めたら、作成済みの次回分(未完了)も止める。完了済みの元タスクから止められるように
  if (patch.recur !== undefined && !patch.recur && existing.recur) {
    db.update(tasks)
      .set({ recur: null, updatedBy: actor, updatedAt: nowIso() })
      .where(and(eq(tasks.recurFrom, id), notInArray(tasks.status, ["done", "archived"])))
      .run();
  }
  const result = updated ? toApi(updated) : null;
  // AI委任タスクが着手可能(todo)になったらディスパッチ(webhook/プッシュ)を試みる
  if (
    result &&
    result.assigneeType === "ai" &&
    result.status === "todo" &&
    !isWaitingOn(result) &&
    // 手を引いた委任も、次のセッションを起こす(webhook で動かす運用では次の巡回まで止まった)
    (existing.status !== "todo" || existing.assigneeType !== "ai" || unclaiming) &&
    // 送った文の作業を始めた AI 自身は、もう起きている(#1792)
    opts.reason !== "sent" &&
    // 完了した後のやり取り(#1816)は、作業の委任ではない。送り先の AI の返信待ちに出る
    opts.reason !== "talk" &&
    // 片付けを望んだらしい回答の委任では起こさない(起こされたセッションが指示書だけ読んで着手した)
    !archiveRequestPending(id)
  ) {
    // 自分の占有で作業中から Todo へ戻した時も「手を引いた」(1日1回まで)として送る(作業中を経ると何度でも送っていた)
    void dispatchAiTask(
      result,
      actor,
      unclaiming || (actor.startsWith("ai:") && existing.status === "doing" && existing.claimedBy === actor)
        ? { reason: "unclaimed" }
        : undefined
    );
  }
  return result;
}

/**
 * ステータスを直前の状態に戻す(完了の取り消し等)。
 * 現在のステータスへの遷移ログから from を拾う。見つからなければ todo に戻す
 */
/**
 * @param from 取り消したい状態(例 "done")。今の状態が違えば何もしない。
 *   電波が弱いと同じ取り消しが2回届き、done → todo → done と往復するのを防ぐ
 */
/** 直近の検収が「次回分へ引き継いだ差し戻し」か */
function carriedRejection(id: string): boolean {
  const log = getDb()
    .select()
    .from(activityLog)
    .where(and(eq(activityLog.taskId, id), eq(activityLog.action, "review")))
    .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
    .limit(1)
    .get();
  if (!log) return false;
  try {
    const d = JSON.parse(log.detail ?? "{}");
    return d.result === "reject" && !!d.carriedTo;
  } catch {
    return false;
  }
}

export function revertStatus(id: string, actor: Actor, from?: string): Task | null {
  const db = getDb();
  const existing = db.select().from(tasks).where(eq(tasks.id, id)).get();
  if (!existing) return null;
  if (from !== undefined && existing.status !== from) return toApi(existing);
  // 取り消せるのは完了・Archive だけ(画面もそこでしか使わない)。差し戻し後の Todo を戻すと、人間の完了として検収から消えた
  if (!["done", "archived"].includes(existing.status)) {
    throw new ValidationError("取り消せる完了がありません");
  }
  // 差し戻しを次回分へ引き継いだ完了は戻さない(戻すと同じ日課が2本開く。承認の取り消しと同じ扱い)
  if (carriedRejection(id)) {
    throw new ValidationError("差し戻しを次回分へ引き継いだ完了は取り消せません。やり直しは次回分で行ってください");
  }
  const logs = db
    .select()
    .from(activityLog)
    .where(and(eq(activityLog.taskId, id), eq(activityLog.action, "status_change")))
    .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
    .limit(20)
    .all();
  let previous: string | undefined;
  let talkClosed = 0;
  for (const log of logs) {
    try {
      const detail = JSON.parse(log.detail ?? "{}") as { from?: string; to?: string; talk?: boolean };
      if (detail.to === existing.status && detail.from) {
        previous = detail.from;
        if (detail.talk) talkClosed = log.id;
        break;
      }
    } catch {
      // 壊れたdetailは飛ばす
    }
  }
  // 完了した後のやり取り(#1816)の途中で閉じた物は、話の途中へ戻す(完了の記録は控えたまま)。
  // 下の取り消しより先に見る。後にすると、やり取りの前の「完了にする」を取り消し、元の完了日が消えた。答えが届いてから閉じた物は、下で報告待ちへ戻す
  if (talkClosed && previous !== "doing") return updateTask(id, { status: "todo" }, actor, { reason: "talk", undoOf: talkClosed });
  // 報告待ちを閉じた直後の取り消し(行のチェック・置き場の選択のトースト)は、報告待ちへ戻す(#459)。
  // ふつうに戻すと報告の印が外れ、選ぶ前の報告がAIの委任に戻った。「完了にする」の取り消しと同じにする
  const last = latestReviewResult(id);
  if (
    actor === "human" &&
    existing.reportedAt &&
    ((existing.status === "done" && last === "approve") || (existing.status === "archived" && last === "withdraw"))
  ) {
    return reviewTask(id, "undo", undefined, actor);
  }
  let target =
    previous && (TASK_STATUSES as readonly string[]).includes(previous) ? previous : "todo";
  // 判断待ちは「未回答の質問がある」状態。質問が閉じていれば Todo に戻す(質問ゼロの判断待ちを作らない)
  if (target === "waiting" && countOpenQuestions(id) === 0) target = "todo";
  // AIは完了から作業中へは戻せない(着手は Todo・作業中から)。自分の完了を取り消す時は Todo へ戻す
  if (target === "doing" && actor.startsWith("ai:")) target = "todo";
  // AIの完了は complete_task(報告つき)だけ。取り消しの取り消しで報告なしの完了を作らせない
  if (target === "done" && actor.startsWith("ai:")) {
    throw new ValidationError("AIは取り消しで完了に戻せません。complete_task で報告をつけて完了してください");
  }
  // 他者待ちは「Todo + 待ち相手」で持つ。完了でも待ち相手は残すので、Todo へ戻す時は相手ごと戻す
  const keepWho = target === "todo" && !!existing.waitingFor?.trim() && !existing.waitingFor.startsWith("質問:");
  return updateTask(id, { status: target, ...(keepWho ? { waitingFor: existing.waitingFor! } : {}) }, actor, {
    allowWaiting: target === "waiting",
  });
}

export function deleteTask(id: string, actor: Actor): boolean {
  const db = getDb();
  const existing = db.select().from(tasks).where(eq(tasks.id, id)).get();
  if (!existing) return false;
  assertNotHeldByOther(existing, actor);
  // AIが消せるのは、自分が起票して人間の手がまだ入っていない物だけ。
  // 未検収の完了や人間の Inbox を消すと、人間は仕事があったこと自体に気づけない(Archive と同じ理由)
  if (actor.startsWith("ai:")) {
    // 人間が下に子を作った物も、人間の手が入った物として扱う。
    // 質問への回答と、回答で台帳が動かした記録は「手を入れた」に数えない(答えただけで消せなくなった)
    const humanTouched =
      db
        .select({ id: activityLog.id, action: activityLog.action, detail: activityLog.detail })
        .from(activityLog)
        .where(and(eq(activityLog.taskId, id), eq(activityLog.actor, "human")))
        .all()
        .find((l) => !/"kind":"answer"|"reason":"answer"/.test(l.detail ?? "")) ??
      db
        .select({ id: tasks.id })
        .from(tasks)
        .where(and(eq(tasks.parentId, id), eq(tasks.createdBy, "human")))
        .get();
    if (
      existing.createdBy !== actor ||
      existing.completedAt ||
      ["done", "archived"].includes(existing.status) ||
      // 報告待ち(#459)は人間が報告を見る前に消さない
      isReportPending(existing) ||
      humanTouched
    ) {
      throw new ValidationError(
        "AIが削除できるのは、自分が起票して人間の手が入っていないタスクだけです。不要と思う時は ask_human で options に「Archive する」「続ける」を入れて聞いてください(人間が「Archive する」を選ぶと台帳が片付けます)(add_comment は人間に通知されず、他のセッションにも出続けます)"
      );
    }
  }
  // 他のセッションが質問中のタスクは消さない(質問が宙に浮き、そのセッションは回答を待ち続けた)
  if (actor.startsWith("ai:") && openQuestionAskers(id).some((a) => a !== actor)) {
    throw new ValidationError("他のセッションの質問に回答が付くまで、このタスクは削除できません");
  }
  // 残った未回答の質問は取り下げとして閉じる(🔔や回答の入口に孤児を残さない)
  db.update(questions)
    .set({ answer: "(取り下げ: タスク削除)", answeredBy: actor, answeredAt: nowIso() })
    .where(and(eq(questions.taskId, id), isNull(questions.answeredAt)))
    .run();
  // 繰り返しの連なりを切らない。次の回は消した回の前の回へ付け直す。最初の回を消した時は、
  // 次の回が新しい最初の回になるので起票者を引き継ぐ(切れると起票者が system になり、
  // 人間の日課の題名・受け入れ条件をAIが変えられた。自動承認も外れた)
  const successors = db.select({ id: tasks.id }).from(tasks).where(eq(tasks.recurFrom, id)).all();
  if (successors.length > 0) {
    const origin = originCreator(existing);
    db.update(tasks)
      // 更新日時も動かす。付け直した回は前の回の完了が作った物ではないので、その完了の取り消しで消さない
      .set({
        ...(existing.recurFrom ? { recurFrom: existing.recurFrom } : { recurFrom: null, createdBy: origin }),
        updatedAt: nowIso(),
      })
      .where(eq(tasks.recurFrom, id))
      .run();
  }
  db.delete(tasks).where(eq(tasks.id, id)).run();
  // 付けた写真も消す(取り込みを消したら、元の写真も要らない。#239)
  const photos = db.select({ id: attachments.id }).from(attachments).where(eq(attachments.taskId, id)).all();
  db.delete(attachments).where(eq(attachments.taskId, id)).run();
  const files = db.select({ id: taskFiles.id }).from(taskFiles).where(eq(taskFiles.taskId, id)).all();
  db.delete(taskFiles).where(eq(taskFiles.taskId, id)).run();
  // 動画や zip と、多い時の写真の中身は、ディスクにある(#1794・#1818)
  dropStored([...photos, ...files].map((f) => f.id));
  // 消したタスクに付いた依存関係も消す(図に行き先の無い矢印を残さない)
  db.delete(taskDeps).where(or(eq(taskDeps.taskId, id), eq(taskDeps.dependsOn, id))).run();
  logActivity(id, actor, "delete", { title: existing.title });
  // AI が人間の担当のタスクを消した記録(#1227)。題名を残す(タスクはもう無い)
  if (existing.assigneeType !== "ai") recordAiChange({ kind: "task_delete", actor, taskId: id, seq: existing.seq, title: existing.title });
  // 子タスクは親を外して残す(消えた親を指したままだと、その下に子を作れない)
  const orphans = db.select({ id: tasks.id }).from(tasks).where(eq(tasks.parentId, id)).all();
  if (orphans.length > 0) {
    db.update(tasks).set({ parentId: null, updatedAt: nowIso() }).where(eq(tasks.parentId, id)).run();
    for (const o of orphans) logActivity(o.id, SYSTEM_ACTOR, "update", { parentId: null, reason: "parent_deleted" });
  }
  return true;
}

/**
 * コメントの種類。会話(未指定)と、台帳の判定に使う記録を区別する。
 * 絵文字の接頭辞は表示用で、判定には使わない
 */
/** read は、AI が返事を書かずに付ける「読みました」の印(#1792)。返した事に数えるが、人間には知らせない */
export type CommentKind = "note" | "answer" | "withdraw" | "reject" | "report" | "read";

/** 文字列の入力を確かめる(型の違う値で 500 にしない。巨大な本文で履歴と画面を埋めない) */
export function assertText(value: unknown, field: string, max: number, required = true): string {
  if (value === undefined || value === null) {
    if (required) throw new ValidationError(`${field} is required`);
    return "";
  }
  if (typeof value !== "string") throw new ValidationError(`invalid ${field}: 文字列で指定してください`);
  if (required && !value.trim()) throw new ValidationError(`${field} is required`);
  if (value.length > max) throw new ValidationError(`${field} は${max.toLocaleString()}文字までです`);
  return value;
}

/** 完了報告・回答の記録の上限(本文の上限 20,000 に、接頭辞と質問の引用の分を足す) */
export const RECORD_MAX = 21_000;

export function addComment(
  id: string,
  text: string,
  actor: Actor,
  kind?: CommentKind,
  // requireRead: 最後に読んだ後に届いた人間のコメントがあれば断る(#879。MCP の add_comment だけが渡す)
  // decisions: 報告に付ける「決める事」と選択肢(#1625。completeTask だけが渡す)。報告の記録に一緒に残す
  // tidy: 報告に付ける「題名の案」と「合流した元のタスク」(#1743。completeTask だけが渡す)
  // decided: 最後に決まった事の1行(#1744。completeTask だけが渡す)
  // to: 人間がこの AI あてに書いた(秘書の報告 #1754・コメントの「届ける」 #1777)。人間の担当のタスクでも、その AI の返信待ちに出す
  // cross: AI の担当のタスクで、担当でない AI あてに書いた(#1792)。担当には届けず、送り先にだけ届ける
  // pen: 文を書いた人の印。秘書(#1838)か、声で頼まれた AI(#1846。lib/pen.ts)
  opts: { requireRead?: boolean; decisions?: Decision[]; tidy?: Tidy; decided?: string; to?: string; cross?: boolean; pen?: Pen } = {}
): boolean {
  assertText(text, "comment text", kind === "report" || kind === "answer" ? RECORD_MAX : 20_000);
  const db = getDb();
  const existing = db.select().from(tasks).where(eq(tasks.id, id)).get();
  if (!existing) return false;
  // 占有中のタスクにも、ほかのAIはふつうのコメントを書ける(#275)。状態や欄は変えられないので、二重着手にはならない。
  // 書けなかったので、手がかりを渡すために別のタスク(#275)を立てていた。
  // 占有しているAIへの申し送りとして記録する(kind: note)。人間への返事にも、AIの受け取りにも数えない
  // 人間がこの AI あてに送った文(#1792)への返事は、ほかの AI が作業中でも、人間への返事として届ける
  const toMe = !kind || kind === "read" ? pendingFor(id, actor) : null;
  // 声で話す相手の AI が、ほかの AI の受け持つタスクに書いた物(#1848)。会話の間なら人間の頼みとして届け、外なら覚え書きにする。
  // どちらも、受け持ちの AI の返事には数えない(前は返事に数え、返していない人間のコメントが、返信待ちから消えた)
  const beside = kind || toMe ? null : besideOwner(existing, actor);
  const ask = beside === "ask";
  const relay = !kind && !toMe && !ask && heldByOtherAi(existing, actor);
  if (!relay && !toMe && !ask) assertNotHeldByOther(existing, actor, "comment");
  // 読まずに書くと、別の件でも人間のコメントへの返事に数え、未応答の欄から消えた(#879)。
  // 断って、届いたコメントを見せる。見せた時点で読んだとし、書き直しは通す
  if (opts.requireRead && !relay && !beside && (!kind || kind === "read") && actor.startsWith("ai:")) {
    const unread = unreadHumanComments(id, actor);
    if (unread.length) {
      markRead([id], actor);
      throw new ValidationError(unreadMessage(unread));
    }
  }
  // 人間が書いた後のAIの発言は、人間へ知らせる(add_comment は届かず、返事に気づけなかった)
  const replying = !relay && !beside && actor.startsWith("ai:") && !kind && (!!toMe || humanAwaitsReply(id));
  // 完了した後のやり取り(#1816)に答えた。答えを報告待ちにし、人間が「完了にする」を選ぶまで、あなたの番に出す
  if (!relay && !beside && !kind && answersTalk(existing, actor, !!toMe)) {
    db.transaction(() => {
      if (existing.status !== "doing") updateTask(id, { status: "doing" }, actor, { reason: "talk" });
      logActivity(id, actor, "comment", { text: text.trim(), kind: "report", talk: true, ...(toMe?.cross ? { cross: true } : {}) });
      db.update(tasks).set({ reportedAt: nowIso(), reportedBy: actor, claimedBy: null, claimedAt: null }).where(eq(tasks.id, id)).run();
    });
    notifyReply(existing, actor, text);
    return true;
  }
  logActivity(
    id,
    actor,
    "comment",
    relay ? { text: text.trim(), kind: "note", relay: true } : beside ? { text: text.trim(), ...(ask ? { pen: TALK_PEN } : { cross: true }) } : kind ? { text: text.trim(), kind, ...(toMe?.cross ? { cross: true } : {}), ...(opts.decisions?.length ? { decisions: opts.decisions } : {}), ...(opts.tidy && Object.keys(opts.tidy).length ? { tidy: opts.tidy } : {}), ...(opts.decided ? { decided: opts.decided } : {}) } : { text: text.trim(), ...(toMe?.cross ? { cross: true } : {}), ...(opts.to && actor === "human" ? { to: opts.to, ...(opts.cross ? { cross: true } : {}) } : {}), ...(opts.pen && actor === "human" ? { pen: opts.pen } : {}) }
  );
  if (replying) notifyReply(existing, actor, text);
  // 人間が「今夜は続ける」と書いた夜は、朝まで預からない(#1748)
  if (actor === "human" && kind !== "note" && saysKeepGoing(text)) keepGoingTonight();
  // 占有者の途中経過コメントも「触っている」証拠なので占有を延ばす
  if (existing.claimedBy === actor) {
    db.update(tasks).set({ claimedAt: nowIso() }).where(eq(tasks.id, id)).run();
  }
  return true;
}

/** 声で話す相手の AI が、会話の外で、ほかの AI の受け持つタスクに書いた覚え書き(#1848)。受け持ちの AI の返事に数えない */
const isAsideNote = (actor: string, d: { cross?: unknown }): boolean => d.cross === true && isAppActor(actor);

/**
 * 声で話す相手の AI(Claude アプリ)が、ほかの AI の受け持つタスクに書く時の扱い(#1848)。
 * ask: 声の会話の間。人間の頼みとして、受け持ちの AI の返信待ちに出す / aside: 会話の外(時刻で動く仕事など)。覚え書き / null: ふつうのコメント
 */
function besideOwner(t: TaskRow, actor: Actor): "ask" | "aside" | null {
  if (!isAppActor(actor) || ["done", "archived"].includes(t.status)) return null;
  const asker = t.status === "waiting" ? openAskers([t.id]).get(t.id) : undefined;
  const holder = asker ?? (isReportPending(t) ? t.reportedBy : claimActive(t) ? t.claimedBy : null);
  const owner = holder?.startsWith("ai:") ? holder : t.assigneeType === "ai" ? (t.assigneeId ?? "") : null;
  if (owner === null || (owner && sentOwner(owner) === sentOwner(actor))) return null;
  return inTalk(actor) ? "ask" : "aside";
}

/** add_comment の返事に添える、どこに届いたか。声で話す相手の AI が、ほかの AI の受け持つタスクに書いた時だけ */
export function besideNote(id: string): string | null {
  const c = getDb().select().from(activityLog).where(and(eq(activityLog.taskId, id), eq(activityLog.action, "comment"))).orderBy(desc(activityLog.id)).limit(1).get();
  if (!c || !isAppActor(c.actor)) return null;
  if (getTask(id)?.status === "done") return "完了したタスクなので、AI には届きません。人間の頼みなら、live_do の ask で頼んでください";
  const d = JSON.parse(c.detail ?? "{}") as { pen?: unknown; cross?: unknown; relay?: unknown };
  if (d.pen === TALK_PEN) return "このタスクを受け持つ AI に、人間の頼みとして届きます。返事が来るまで、その AI の一覧に出続けます";
  return d.cross || d.relay ? "覚え書きとして残しました。受け持ちの AI の返信待ちには出ません。人間の頼みなら、live_do の ask で頼んでください" : null;
}

/** 未回答の質問を出した AI(タスクごと。最初の質問) */
function openAskers(ids?: string[]): Map<string, string> {
  const rows = getDb()
    .select({ taskId: questions.taskId, by: questions.askedBy })
    .from(questions)
    .where(and(isNull(questions.answeredAt), ids ? inArray(questions.taskId, ids) : undefined))
    .orderBy(desc(questions.createdAt), desc(questions.id))
    .all();
  return new Map(rows.map((r) => [r.taskId, r.by]));
}

/** 完了した後のやり取り(#1816)で、この AI の発言が答えになるか。話しかけた相手の AI(担当の AI も)の物だけ。横から書いた AI の物は、ふつうのコメント */
function answersTalk(t: TaskRow, actor: Actor, toMe: boolean): boolean {
  if (!t.talk || !actor.startsWith("ai:") || !(t.status === "todo" || (isReportPending(t) && toMe))) return false;
  return toMe || (t.assigneeType === "ai" && t.assigneeId === sentOwner(actor)) || sentSince(t.id, actor, readTalk(t.talk)?.completedAt ?? "");
}

/**
 * 完了したタスクに、人間が「AI に送る」で書く時に、完了から Todo へ戻す(#1816)。送った文より先に呼ぶ。
 * 話への答えが届いた物(報告待ち)に、また書く時も同じ。それ以外の物は、動かさずに返す
 */
export function openTalk(id: string): Task | null {
  const row = getDb().select().from(tasks).where(eq(tasks.id, id)).get();
  if (!row) return null;
  const again = !!row.talk && isReportPending(row);
  return row.status === "done" || again ? updateTask(id, { status: "todo" }, "human", { reason: "talk" }) : toApi(row);
}

/**
 * 人間が、自分用の覚え書き(#1792)を残す。コメントとは別の種類の記録にする。
 * コメントを読む所(返事を待つ一覧・通知・報告への返事・質問への答え)は60か所あり、印だけで分けると、どこかで AI を呼んでしまう
 */
export function addMemo(id: string, text: string): boolean {
  assertText(text, "comment text", 20_000);
  if (!getDb().select({ id: tasks.id }).from(tasks).where(eq(tasks.id, id)).get()) return false;
  logActivity(id, "human", "memo", { text: text.trim() });
  return true;
}

export const READ_MARK = "読みました";

/**
 * 返事も作業も要らない人間の文(「ありがとう」「了解」)に、AI が「読みました」の印だけを付ける(#1792)。
 * 一覧からは消え、人間の画面の「返事待ち」も消える。通知は出さない。答える文が無い時は断る(読んだ印だけが増えないように)
 */
export function markReadOnly(id: string, actor: Actor): boolean {
  if (!actor.startsWith("ai:")) throw new ValidationError("「読みました」の印は、AI が付けます");
  const row = getDb().select().from(tasks).where(eq(tasks.id, id)).get();
  if (!row) return false;
  const last = latestCommentByTask().get(id);
  if (!pendingFor(id, actor) && (heldByOtherAi(row, actor) || last?.actor !== "human" || last.kind)) throw new ValidationError("返事を待っている人間のコメントは、ありません");
  if (!addComment(id, READ_MARK, actor, "read", { requireRead: true })) return false;
  // お礼だけで話が終わった(#1816)。返事を待つ物が残っていなければ、元の完了の記録のまま、完了に戻す
  if (row.talk && row.status === "todo" && pendingSends(id).length === 0) updateTask(id, { status: "done" }, SYSTEM_ACTOR, { reason: "talk" });
  return true;
}

/**
 * 「待っている」(#460)で足した前提のうち、まだ終わっていない物を外す。人間が質問に答えた時と、報告で
 * 「続けて依頼する」「自分で続ける」を選んだ時に呼ぶ(29回目)。待つのは、人間が答える・選ぶまでの間である。
 * 答えた後も前提に残すと、AIは前提待ちとして手を止め、人間の AI画面は「AIの番」と出して待ちの印も消えた。
 * 手続きのタスクは残す(完了は人間が決める)。待ちで足した前提は、lib/waitOn.ts が残す「⏳ #N「…」を待つ」の
 * コメントで見分ける。依存図や set_dependencies で付けた前提は外さない。外した番号を返す
 */
export function endWaitOnPrereqs(taskId: string, actor: Actor, why: string): number[] {
  const db = getDb();
  const marked = new Set<number>();
  const notes = db
    .select({ detail: activityLog.detail })
    .from(activityLog)
    .where(
      and(
        eq(activityLog.taskId, taskId),
        eq(activityLog.action, "comment"),
        eq(activityLog.actor, "human"),
        like(activityLog.detail, "%⏳ #%")
      )
    )
    .all();
  for (const c of notes) {
    try {
      const d = JSON.parse(c.detail ?? "{}") as { text?: unknown; kind?: unknown };
      const m = d.kind === "note" && typeof d.text === "string" ? d.text.match(/^⏳ #(\d+)「/) : null;
      if (m) marked.add(Number(m[1]));
    } catch {
      // 壊れた記録は飛ばす
    }
  }
  if (marked.size === 0) return [];
  const edges = db.select({ dependsOn: taskDeps.dependsOn }).from(taskDeps).where(eq(taskDeps.taskId, taskId)).all();
  if (edges.length === 0) return [];
  const open = db
    .select({ id: tasks.id, seq: tasks.seq, status: tasks.status })
    .from(tasks)
    .where(inArray(tasks.id, edges.map((e) => e.dependsOn)))
    .all()
    .filter((p) => p.seq !== null && marked.has(p.seq) && p.status !== "done" && p.status !== "archived");
  if (open.length === 0) return [];
  db.delete(taskDeps)
    .where(and(eq(taskDeps.taskId, taskId), inArray(taskDeps.dependsOn, open.map((p) => p.id))))
    .run();
  const seqs = open.map((p) => p.seq!).sort((a, b) => a - b);
  const refs = seqs.map((s) => `#${s}`).join("・");
  logActivity(taskId, actor, "deps", {
    text: `🔗 前提から ${refs} を外した(${why}。手続きの ${refs} は残る)`,
    added: [],
    removed: open.map((p) => p.id),
  });
  return seqs;
}

export const AI_DIGEST_MAX_LINES = 3;
export const AI_DIGEST_MAX_LINE = 100;

/**
 * AIが保つ要約・現状を書き換える(空文字で消す)。
 * 人間の題名・説明は変えられないので、別の欄に持つ(「あとで読む」の題では一覧で中身が分からず、
 * 事業系タスクの「今北産業」を説明の先頭に保てなかった)。更新日時は動かさない(停滞の判定を延ばさない)
 */
export function setAiDigest(id: string, text: unknown, actor: Actor): Task | null {
  if (!actor.startsWith("ai:")) throw new ValidationError("AIの要約は AI だけが書けます");
  if (typeof text !== "string") throw new ValidationError("text は文字列で指定してください");
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length > AI_DIGEST_MAX_LINES) {
    throw new ValidationError(`AIの要約は${AI_DIGEST_MAX_LINES}行までです(今は${lines.length}行)`);
  }
  const long = lines.find((l) => l.length > AI_DIGEST_MAX_LINE);
  if (long) throw new ValidationError(`AIの要約は1行${AI_DIGEST_MAX_LINE}字までです: ${long.slice(0, 20)}…`);
  const db = getDb();
  const existing = db.select().from(tasks).where(eq(tasks.id, id)).get();
  if (!existing) return null;
  assertNotHeldByOther(existing, actor, "comment");
  const digest = lines.length ? lines.join("\n") : null;
  db.update(tasks)
    .set({ aiDigest: digest, aiDigestAt: digest ? nowIso() : null })
    .where(eq(tasks.id, id))
    .run();
  return toApi(db.select().from(tasks).where(eq(tasks.id, id)).get()!);
}

/**
 * AIのコメントを人間に知らせるか(#278)。人間の最後の発言が、ふつうのコメントか、回答欄に書いた文(選択肢以外)なら知らせる。
 * その後のAIの発言も、人間がまた書くまで毎回知らせる(同じタスクの通知は端末で1通にまとまる)。
 * #269 で、人間の問いへの答えがAIの3通目になり、通知が出なかった。回答欄に書いた問いへの答えも同じだった。
 * 選択肢を選んだだけの回答の後は知らせない(受け取りの返事で通知が増えるため)
 */
export function humanAwaitsReply(id: string): boolean {
  const rows = getDb()
    .select({ actor: activityLog.actor, detail: activityLog.detail, createdAt: activityLog.createdAt })
    .from(activityLog)
    .where(and(eq(activityLog.taskId, id), eq(activityLog.action, "comment"), or(inArray(activityLog.actor, ["human", CLONE_ACTOR]), talkPenned())))
    .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
    .limit(20)
    .all();
  for (const r of rows) {
    let kind: string | undefined;
    try {
      kind = JSON.parse(r.detail ?? "{}").kind;
    } catch {
      continue;
    }
    if (kind === "note") continue;
    // クローンの答え(#1261 の段3)は、選択肢を選んだだけの答えと同じ(受け取りの返事で、人間に通知しない)
    if (r.actor === CLONE_ACTOR) return false;
    if (!kind) return true;
    return kind === "answer" && answeredInOwnWords(id, r.createdAt);
  }
  return false;
}

/** at の回答が、選択肢ではなく人間が自分で書いた文か(選択肢の無い質問への回答も含む) */
function answeredInOwnWords(id: string, at: string): boolean {
  const until = new Date(Date.parse(at) + 1000).toISOString();
  const q = getDb()
    .select({ answer: questions.answer, options: questions.options })
    .from(questions)
    .where(and(eq(questions.taskId, id), eq(questions.answeredBy, "human"), lte(questions.answeredAt, until)))
    .orderBy(desc(questions.answeredAt), desc(questions.id))
    .get();
  if (!q?.answer) return false;
  let options: string[] = [];
  try {
    const v = JSON.parse(q.options ?? "[]");
    if (Array.isArray(v)) options = v.map(String);
  } catch {
    // 壊れた選択肢は、選択肢の無い質問として扱う
  }
  // 選択肢に写真やファイルを添えただけ(#1811)の答えは、選択肢を選んだ答え。「書いて答える」に添えた物は、書いた中身と同じに見る
  const said = withoutAttachmentNotes(q.answer);
  if (said !== q.answer.trim() && isWriteInOption(said)) return true;
  return !options.some((o) => o.trim() === said);
}

/**
 * 定型の記録(kind: note)を残す。同じ本文が直近1分にあれば足さない
 * (電波が弱く同じ更新が再送されると、📅 の記録が2件付いていた)。
 * 端末が操作ごとの鍵(key)を付けた時は、時間に関係なく同じ鍵の記録を重ねない(打ち切りの後、1分以上経っての再送)
 */
export function addNote(id: string, text: string, actor: Actor, key?: string): boolean {
  const db = getDb();
  if (key) {
    const same = db
      .select({ id: activityLog.id })
      .from(activityLog)
      .where(and(eq(activityLog.taskId, id), eq(activityLog.action, "comment"), like(activityLog.detail, `%"key":${JSON.stringify(key)}%`)))
      .get();
    if (same) return true;
  }
  const since = new Date(Date.now() - 60_000).toISOString();
  const recent = db
    .select()
    .from(activityLog)
    .where(and(eq(activityLog.taskId, id), eq(activityLog.action, "comment"), sql`${activityLog.createdAt} >= ${since}`))
    .all();
  if (recent.some((c) => {
    try {
      return JSON.parse(c.detail ?? "{}").text === text.trim();
    } catch {
      return false;
    }
  })) {
    return true;
  }
  if (!key) return addComment(id, text, actor, "note");
  assertText(text, "comment text", 20_000);
  const existing = db.select().from(tasks).where(eq(tasks.id, id)).get();
  if (!existing) return false;
  assertNotHeldByOther(existing, actor, "comment");
  logActivity(id, actor, "comment", { text: text.trim(), kind: "note", key });
  return true;
}

/** 更新履歴ベル用: 全タスク横断の履歴フィード(タスク情報付き・新しい順) */
/** 通知の一覧(新しい順)。after を渡すと、その番号より後の行だけ */
/** 履歴(新しい順)。hideAiFrom を付けると、その時刻から後に AI が書いた行を除いてから、件数を数える(夜の間のベル。#1748) */
export function activityFeed(limit = 100, after = 0, hideAiFrom?: string) {
  return getDb()
    .select({
      id: activityLog.id,
      taskId: activityLog.taskId,
      actor: activityLog.actor,
      action: activityLog.action,
      detail: activityLog.detail,
      createdAt: activityLog.createdAt,
      taskSeq: tasks.seq,
      taskTitle: tasks.title,
    })
    .from(activityLog)
    .leftJoin(tasks, eq(activityLog.taskId, tasks.id))
    .where(and(after ? gt(activityLog.id, after) : undefined, hideAiFrom ? sql`NOT (${activityLog.actor} LIKE 'ai:%' AND ${activityLog.createdAt} >= ${hideAiFrom})` : undefined))
    .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
    .limit(limit)
    .all();
}

/** サイドバーのバッジ用: ステータスごとの件数。assigneeType指定時は担当者で絞る */
export function countsByStatus(assigneeType?: string): Record<string, number> {
  maybePromoteScheduled();
  const rows = getDb()
    .select({ status: tasks.status, count: sql<number>`count(*)` })
    .from(tasks)
    .where(
      assigneeType && ["human", "ai"].includes(assigneeType)
        ? eq(tasks.assigneeType, assigneeType)
        : undefined
    )
    .groupBy(tasks.status)
    .all();
  const counts: Record<string, number> = {};
  for (const status of TASK_STATUSES) counts[status] = 0;
  for (const row of rows) counts[row.status] = row.count;
  // 「待ち」の一覧の件数: 判断待ちと、待ち相手のある Todo(lib/place.ts の inPlaceView と同じ顔ぶれ。#237)
  const waitingOn = getDb()
    .select({ count: sql<number>`count(*)` })
    .from(tasks)
    .where(
      and(
        eq(tasks.status, "todo"),
        sql`trim(coalesce(${tasks.waitingFor}, '')) <> ''`,
        sql`${tasks.waitingFor} NOT LIKE '質問:%'`,
        assigneeType && ["human", "ai"].includes(assigneeType) ? eq(tasks.assigneeType, assigneeType) : undefined
      )
    )
    .get();
  counts[WAITING_PLACE] = (counts.waiting ?? 0) + (waitingOn?.count ?? 0);
  return counts;
}

/* ===== 検収キュー: AIが完了にしたタスクの人間による承認/差し戻し ===== */

/** AIが完了にして、まだ人間が検収していないタスク(待たせている順=古い順) */
/** 直近の自動承認(繰り返し・受け入れ条件ありのAIタスク)。検収画面で折りたたんで見せ、後から差し戻せる */
export function listAutoApproved(days = 7): Task[] {
  const since = new Date(Date.now() - days * 24 * 3600_000).toISOString();
  return getDb()
    .select()
    .from(tasks)
    .where(
      and(
        eq(tasks.status, "done"),
        eq(tasks.reviewedBy, AUTO_REVIEWER),
        sql`${tasks.reviewedAt} >= ${since}`
      )
    )
    .orderBy(desc(tasks.reviewedAt))
    .all()
    .map(toApi);
}

/** 報告待ち(#459): AIが報告し、作業中のまま人間が選ぶのを待っている物 */
export const reportPendingWhere = () => and(eq(tasks.status, "doing"), isNotNull(tasks.reportedAt));

/** 報告待ち(待たせている順=古い順) */
export function listUnreviewed(): Task[] {
  return getDb().select().from(tasks).where(reportPendingWhere()).orderBy(asc(tasks.reportedAt)).all().map(toApi);
}

/** 未検収の件数だけ(サイドバーの数。行を読み込まずに数える。#457) */
export function countUnreviewed(): number {
  return getDb().select({ n: sql<number>`count(*)` }).from(tasks).where(reportPendingWhere()).get()?.n ?? 0;
}

/**
 * 報告待ち(#459)のうち、人間が報告の後にコメントで返し、AIの返事を待っている物(#714)。
 * AIへ届ける決まり(listNeedsResponse)と同じに見る。報告したのがAIで、会話の最新が人間のふつうのコメントの時。
 * 選ぶのは人間のままだが、AIが返すまでは「AIの番」に数える。数えないと、返した後も「あなたの番」に残った。
 * AIがコメントで返すと、あなたの番に戻る(報告のし直しは complete_task が断り、add_comment で返す)。
 * ids を省くと、報告待ちのすべてを見る
 */
export function awaitingAiReply(ids?: string[]): Set<string> {
  const out = new Set<string>();
  if (ids && ids.length === 0) return out;
  const db = getDb();
  const pending = db
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(reportPendingWhere(), like(tasks.reportedBy, "ai:%"), ...(ids ? [inArray(tasks.id, ids)] : [])))
    .all()
    .map((r) => r.id);
  if (pending.length === 0) return out;
  const rows = db
    .select({ taskId: activityLog.taskId, actor: activityLog.actor, detail: activityLog.detail })
    .from(activityLog)
    .where(and(inArray(activityLog.taskId, pending), eq(activityLog.action, "comment"), ne(activityLog.actor, SYSTEM_ACTOR)))
    .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
    .all();
  const seen = new Set<string>();
  for (const c of rows) {
    if (seen.has(c.taskId)) continue;
    let kind: string | undefined;
    let human = false;
    try {
      const d = JSON.parse(c.detail ?? "{}") as { text?: string; kind?: string; cross?: unknown };
      // 声の会話の AI が、会話の外で書いた覚え書き(#1848)も飛ばす
      if (isAutoNote(d) || isAsideNote(c.actor, d)) continue;
      kind = d.kind;
      human = fromHuman(c.actor, d);
    } catch {
      // 壊れたコメントは飛ばす(latestCommentByTask と同じ)
      continue;
    }
    seen.add(c.taskId);
    if (human && !["reject", "answer", "withdraw"].includes(kind ?? "")) out.add(c.taskId);
  }
  return out;
}

/**
 * AIの報告への人間の判断(#268)。approve=完了にする(記録のみ) / reject=続けて依頼する(todoへ戻し、依頼の文をコメント) /
 * withdraw=取り下げる(完了にせず Archive へ片付ける) / takeover=自分で続ける(開いたまま自分の Todo へ。#279) /
 * undo=直前の「完了にする」「取り下げる」「自分で続ける」の取り消し。
 * AIの報告は作業中のまま待つ(報告待ち。#459)。どれを選んでも報告の印は外れる
 */
export function reviewTask(
  id: string,
  action: "approve" | "reject" | "undo" | "withdraw" | "takeover",
  reason: string | undefined,
  actor: Actor,
  /** クローンの下書き(#1261)の「この答えで送る」「直して送る」から選んだ時の、下書きの番号。直したかを数えるため */
  opts: { fromDraft?: number | null } = {}
): Task | null {
  return reviewTaskWithDraft(id, action, reason, actor, opts).task;
}

/**
 * reviewTask と同じ。下書きと違う選び方にした時は、その下書きの番号(differedDraft)も返す。
 * 画面(app/api/review)が、一言の訳の欄(#1439)を出すのに使う
 */
export function reviewTaskWithDraft(
  id: string,
  action: "approve" | "reject" | "undo" | "withdraw" | "takeover",
  reason: string | undefined,
  actor: Actor,
  /** picks は、報告の「決める事」で押した物(#1625)。reason には、そこから作った文が入っている。数えるために記録へ残す */
  opts: { fromDraft?: number | null; picks?: DecisionPick[] } = {}
): { task: Task | null; differedDraft: number | null } {
  // 選ぶ前の報告(作業中 + 報告の印)。選び終えたら、その報告の下書きを閉じる(完了にする・取り下げるは updateTask が先に閉じる)
  const before = action === "undo" ? undefined : getDb().select({ status: tasks.status, reportedAt: tasks.reportedAt }).from(tasks).where(eq(tasks.id, id)).get();
  const result = reviewTaskOnce(id, action, reason, actor, opts.picks);
  if (!result || !before?.reportedAt || !isReportPending(before)) return { task: result, differedDraft: null };
  resolveReportDraft(id, before.reportedAt, action, typeof reason === "string" ? reason : undefined, opts.fromDraft ?? null, nowIso());
  return { task: result, differedDraft: differedReportDraft(id, before.reportedAt) };
}

function reviewTaskOnce(
  id: string,
  action: "approve" | "reject" | "undo" | "withdraw" | "takeover",
  reason: string | undefined,
  actor: Actor,
  picks?: DecisionPick[]
): Task | null {
  reason = assertText(reason, "reason", 20_000, false) || undefined;
  // 検収は「人間による」承認がこのアプリの背骨。AIの自己検収を許さない
  if (actor !== "human") {
    throw new ValidationError("検収は人間のみが行えます(AIセッションからは実行できません)");
  }
  const db = getDb();
  const existing = db.select().from(tasks).where(eq(tasks.id, id)).get();
  if (!existing) return null;
  if (action === "undo") return undoReview(existing, actor);
  // 選べるのは報告待ち(AIが報告し、作業中のまま人間を待っている物。#459)だけ。
  // ほかの状態へ通すと、報告の無い完了や二重の判断が記録に残った
  if (!isReportPending(existing)) {
    throw new ValidationError(
      (existing.status === "done" || existing.status === "archived") && existing.reviewedAt
        ? "この報告は選び済みです"
        : "選べる報告がありません(AIが報告して、あなたが選ぶのを待っているタスクだけ選べます)"
    );
  }
  // 完了にする・取り下げる: 置き場を変えるだけ。完了者(報告したAI)と判断の記録は lib/transitions.ts が付ける
  if (action === "approve") return updateTask(id, { status: "done" }, actor);
  if (action === "withdraw") return updateTask(id, { status: "archived" }, actor);
  // 自分で続ける(#279): AIの分の報告を受け取り、人の分を自分の Todo として続ける。完了にせず開いたまま、AIの名指しを外す。
  // 例: AIが書類の要否を調べ、住民票は人が取る(#155)。完了にする・続けて依頼する・取り下げるの、どれも合わなかった
  if (action === "takeover") {
    // 報告で完了にしていた頃の日課は、次の回が開いている。この回を開いたまま残すと、同じ日課が2本開く
    if (existing.recur && openSuccessor(id)) throw new ValidationError("日課の報告は「自分で続ける」を選べません(次の回が開いています)");
    // 待っている(#460)で足した前提は、選んだ時点で待ち終わり(29回目)
    endWaitOnPrereqs(id, actor, "報告で「自分で続ける」を選んだため");
    // 取り消しで戻すため、報告と名指しを残す
    logActivity(id, actor, "review", {
      result: "takeover",
      reportedBy: existing.reportedBy,
      reportedAt: existing.reportedAt,
      assigneeType: existing.assigneeType,
      assigneeId: existing.assigneeId,
      // 完了した後のやり取り(#1816)の答えなら、元の完了の控えも残す
      ...(existing.talk ? { talked: existing.talk } : {}),
    });
    return updateTask(id, { status: "todo", assigneeType: "human" }, actor, { reason: "takeover" });
  }
  // 完了した後のやり取り(#1816)の答えに、また書いた。差し戻し(やり直し)でなく、続きの話として、答えた AI に送る
  if (existing.talk) {
    const ai = sentOwner(existing.reportedBy ?? "");
    return db.transaction(() => {
      openTalk(id);
      addComment(id, reason?.trim() || "続きをお願いします", actor, undefined, { to: ai });
      return getTask(id);
    });
  }
  // 報告で完了にしていた頃の日課は、報告の時点で次の回が開いている。差し戻しはその次の回に引き継ぐ(同じ日課が2本開くのを防ぐ)。
  // この回は完了のまま判断済みにし、寝かせてある次回分(Backlog・Inbox)は今日のやり直しとしてTodoへ浮上させる。
  // 判断待ち・他者待ちの次回分は置き場を変えず、理由だけ引き継ぐ(質問や待ち相手を消さない)
  const next = existing.recur ? openSuccessor(id) : undefined;
  if (next) {
    // 完了報告の後に人間が書いた指摘も、引き継ぐ理由に添える(「コメント参照」と差し戻すと、次回分に指摘が届かなかった)
    const reportAt = latestReportAt(id);
    const notes = reportAt
      ? db
          .select()
          .from(activityLog)
          .where(and(eq(activityLog.taskId, id), eq(activityLog.action, "comment"), eq(activityLog.actor, "human"), gt(activityLog.createdAt, reportAt)))
          .orderBy(asc(activityLog.createdAt), asc(activityLog.id))
          .all()
          .flatMap((c) => {
            try {
              const d = JSON.parse(c.detail ?? "{}");
              return d.kind ? [] : [textForAi(d)];
            } catch {
              return [];
            }
          })
      : [];
    // 作業中に書かれて返していない指示も添える(単発のタスクでは差し戻しの欄に出るが、次回分では届かなかった)
    const unreplied = unrepliedInstructions(id, startedAt(id, reportAt), reportAt).filter((t) => !notes.includes(t));
    if (unreplied.length) notes.unshift(...unreplied.map((t) => `(作業中の指示)${t}`));
    if (notes.length) reason = `${reason?.trim() || "受け入れ条件を満たしていない"}\n(前回分への指摘)\n${notes.join("\n")}`;
    const text = `🔙 差し戻し: ${reason?.trim() || "受け入れ条件を満たしていない"}`;
    // この回は閉じる(完了者は報告したAI)。判断は下の差し戻しの記録で残す
    updateTask(id, { status: "done" }, actor, { reason: "reject" });
    logActivity(id, actor, "comment", { kind: "reject", text: `${text}\n(やり直しは次回分 #${next.seq} に引き継いだ)` });
    logActivity(id, actor, "review", { result: "reject", reason: reason ?? null, carriedTo: next.id });
    logActivity(next.id, actor, "comment", { kind: "reject", text: `${text}\n(前回分 #${existing.seq} の差し戻しを引き継ぎ)` });
    // 人間担当の日課をAIが報告した時も、引き継いだ差し戻しをそのAIへ届ける(前回分と同じ印を載せる)
    logActivity(next.id, actor, "review", {
      result: "reject",
      reason: reason ?? null,
      carriedFrom: id,
      completedBy: existing.reportedBy,
      humanAssigned: next.assigneeType !== "ai",
      // 今日へ寄せる前の予定日。次の回をこの日から数える(plannedDateBeforeReject)
      plannedDate: next.scheduledDate ?? null,
    });
    if (next.status === "backlog" || next.status === "inbox") {
      updateTask(next.id, { status: "todo", scheduledDate: todayStr() }, actor, { reason: "reject" });
    } else if (["todo", "doing"].includes(next.status) && next.scheduledDate && next.scheduledDate > todayStr()) {
      // 先送り中の Todo・作業中も今日に寄せる(先送りのままだとAIの欄に出ず、差し戻しが届かない)
      updateTask(next.id, { scheduledDate: todayStr() }, actor);
    }
    return toApi(db.select().from(tasks).where(eq(tasks.id, id)).get()!);
  }
  // 待っている(#460)で足した前提は、選んだ時点で待ち終わり。残すと、AIは前提待ちとして手を止めた(29回目)
  endWaitOnPrereqs(id, actor, "報告で「続けて依頼する」を選んだため");
  // 差し戻し: 理由をコメントに残してtodoへ(報告の印は lib/transitions.ts が外す)
  logActivity(id, actor, "comment", {
    kind: "reject",
    text: `🔙 差し戻し: ${reason?.trim() || "受け入れ条件を満たしていない"}`,
    ...(picks ? { picks } : {}),
  });
  // 報告したセッションを残す(人間担当のタスクをAIが報告した時も、差し戻しをそのAIへ届ける)
  logActivity(id, actor, "review", {
    result: "reject",
    reason: reason ?? null,
    completedBy: existing.reportedBy,
    // 差し戻した時点で人間担当だった物だけ、報告したAIへ届ける(後から人間が引き取った物と区別する)
    humanAssigned: existing.assigneeType !== "ai",
    // 繰り返しの回を今日へ寄せる時は、寄せる前の予定日を残す(次の回をこの日から数える)
    ...(existing.recur && existing.scheduledDate && existing.scheduledDate > todayStr() ? { plannedDate: existing.scheduledDate } : {}),
  });
  // 先送り中(予定日が未来)なら今日に寄せる。寄せないと予定日までどの欄にも出なかった(日課の引き継ぎと同じ)
  const deferred = !!existing.scheduledDate && existing.scheduledDate > todayStr();
  return updateTask(id, { status: "todo", ...(deferred ? { scheduledDate: todayStr() } : {}) }, actor, { reason: "reject" });
}

/**
 * 直前の「完了にする」「取り下げる」「自分で続ける」の取り消し。報告待ち(作業中 + 報告の印)へ戻す。
 * 報告で完了にしていた頃(#459 より前)の判断は、完了の記録を報告として戻す
 */
function undoReview(existing: TaskRow, actor: Actor): Task | null {
  const db = getDb();
  const id = existing.id;
  const last = latestReviewResult(id);
  // 戻す報告。報告の印が無い前の記録は、完了の記録(報告で完了にしていた頃)を使う
  const restore = (prev: { reportedAt?: unknown; reportedBy?: unknown; completedAt?: unknown; completedBy?: unknown }) => {
    const at = typeof prev.reportedAt === "string" ? prev.reportedAt : typeof prev.completedAt === "string" ? prev.completedAt : null;
    const by = typeof prev.reportedBy === "string" ? prev.reportedBy : typeof prev.completedBy === "string" ? prev.completedBy : null;
    return at && by?.startsWith("ai:") ? { reportedAt: at, reportedBy: by } : null;
  };
  // 自分で続けるの取り消し(#279): 開いたタスクを、人間が選ぶ前の報告へ戻す。引き取った後に動かしていない物だけ戻す
  if (existing.status !== "done" && existing.status !== "archived" && last === "takeover") {
    const prev = latestReviewDetail(id);
    const report = prev ? restore(prev) : null;
    if (existing.status !== "todo" || latestStatusReason(id) !== "takeover" || !report) {
      throw new ValidationError("取り消せる「自分で続ける」がありません(引き取った後に動かしています)");
    }
    const talked = typeof prev!.talked === "string" ? prev!.talked : null;
    db.update(tasks)
      .set({
        status: "doing",
        ...report,
        // 話の途中へ戻す。引き取った時に戻した日付も、また外す(消えると、次の「完了にする」が新しい完了になった)
        ...(talked ? { talk: talked, ...Object.fromEntries(Object.entries(readTalk(talked)?.put ?? {}).flatMap(([k, v]) => (existing[k as "dueDate"] === v ? [[k, null]] : []))) } : {}),
        assigneeType: prev!.assigneeType === "ai" ? "ai" : "human",
        assigneeId: typeof prev!.assigneeId === "string" ? prev!.assigneeId : null,
        claimedBy: null,
        claimedAt: null,
        updatedAt: nowIso(),
        updatedBy: actor,
      })
      .where(eq(tasks.id, id))
      .run();
    logActivity(id, actor, "status_change", { from: "todo", to: "doing", reason: "undo" });
    logActivity(id, actor, "review", { result: "undo", of: "takeover" });
    // 同じ報告に戻るので、クローンの下書き(#1261)も選ぶ前に戻す
    reopenReportDraft(id, report.reportedAt);
    return toApi(db.select().from(tasks).where(eq(tasks.id, id)).get()!);
  }
  // 完了にする・取り下げるの取り消し。自動承認・差し戻し・繰り返しの差し戻しの引き継ぎは対象外
  const undoable =
    (existing.status === "done" && last === "approve" && existing.reviewedBy === "human") ||
    (existing.status === "archived" && last === "withdraw");
  const report = restore(existing);
  if (!undoable || !report) {
    // 完了にした後で片付けた物も取り消さない(選んだ後に人間が動かした。「自分で続ける」の取り消しと同じ)
    throw new ValidationError(existing.status === "archived" && last !== "approve" ? "取り消せる「取り下げる」がありません" : "取り消せる承認がありません");
  }
  // 作業中へ戻す(次の回の後始末などは updateTask が行う)。報告の印は開いた置き場へ移ると外れるので、付け直す
  const talked = latestReviewDetail(id)?.talk === true;
  updateTask(id, { status: "doing" }, actor, { reason: talked ? "talk" : "undo" });
  db.update(tasks).set({ ...report, reviewedAt: null, reviewedBy: null, claimedBy: null, claimedAt: null }).where(eq(tasks.id, id)).run();
  logActivity(id, actor, "review", { result: "undo", ...(last === "withdraw" ? { of: "withdraw" } : {}), ...(talked ? { talk: true } : {}) });
  reopenReportDraft(id, report.reportedAt);
  const updated = db.select().from(tasks).where(eq(tasks.id, id)).get();
  return updated ? toApi(updated) : null;
}

/* ===== claim: AIセッションの作業占有(二重着手防止) ===== */



export function claimTask(
  id: string,
  actor: Actor
): { ok: boolean; task?: Task; heldBy?: string } {
  const db = getDb();
  const existing = db.select().from(tasks).where(eq(tasks.id, id)).get();
  if (!existing) return { ok: false };
  // 占有はAIセッション同士の二重着手を防ぐ物。人間が占有すると、どのAIも触れなくなる
  if (!actor.startsWith("ai:")) {
    throw new ValidationError("claim はAIセッション専用です");
  }
  // 人間がこの AI あてに送った文(#1792)の作業を始める時は、担当を AI に変える。完了した物は、完了から戻す
  const call = sentCall(toApi(existing), actor);
  if (["done", "archived"].includes(existing.status) && !call) {
    throw new ValidationError("完了/アーカイブ済みのタスクはclaimできません");
  }
  // 報告待ち(#459)は人間が選ぶまで誰も取らない。取ると、選ぶ前の報告に別の作業が重なった
  if (isReportPending(existing)) {
    throw new ValidationError(REPORT_PENDING_MESSAGE);
  }
  if (claimActive(existing) && existing.claimedBy !== actor) {
    return { ok: false, heldBy: existing.claimedBy!, task: toApi(existing) };
  }
  // AIが取れるのは Todo・作業中(と自分の質問の判断待ち)だけ。Backlog・他者待ちを取ると、他のAIのコメントまで止めてしまう
  if (!call && ["inbox", "backlog", WAITING_PLACE].includes(placeOf(existing))) {
    throw new ValidationError(
      humanOwns(existing, "status")
        ? `${STATUS_NAME[placeOf(existing)] ?? existing.status}のタスクは claim できません。人間が Todo に出すまで待ってください`
        : `${STATUS_NAME[placeOf(existing)] ?? existing.status}のタスクは claim できません。自分の起票なので、update_task で status=todo にしてから claim してください`
    );
  }
  // 判断待ちは質問したセッションの物。回答が付くまで他のAIは取らない
  if (existing.status === "waiting" && actor.startsWith("ai:") && openQuestionAskers(id).some((a) => a !== actor)) {
    throw new ValidationError("他のセッションの質問に回答が付くまで、このタスクは取れません");
  }
  // 自分の占有の取り直しは延長だけにし、記録を残さない(着手の時刻が進み、読み落としの知らせが消えていた)
  // ただし人間が引き取った後の取り直しは記録する(手伝いを続けると決めた印。残さないと「人間が着手した」が消えなかった)
  const renewing = existing.claimedBy === actor && claimActive(existing) && !humanTookOver(id, actor);
  if (call) {
    // 自分で作業中にしていた物は、作業中のまま。ほかは Todo に置き、AI が「作業中」にした時刻を着手の記録にする
    const stay = existing.status === "todo" || (existing.status === "doing" && existing.claimedBy === actor);
    updateTask(id, { assigneeType: "ai", assigneeId: sentOwner(actor), ...(stay ? {} : { status: "todo" }) }, actor, { reason: "sent" });
  }
  // 作業を始めたら、話だけの控え(#1816)を捨てる。次に完了にした日が、新しい完了日になる
  const talk = readTalk(existing.talk);
  db.update(tasks)
    .set({ claimedBy: actor, claimedAt: nowIso(), ...(talk ? { talk: null, ...talkPutBack(talk, existing, false) } : {}) })
    .where(eq(tasks.id, id))
    .run();
  if (!renewing) logActivity(id, actor, "claim", null);
  const updated = db.select().from(tasks).where(eq(tasks.id, id)).get();
  return { ok: true, task: updated ? toApi(updated) : undefined };
}

/* ===== 見積り ⇔ タイムブロックの長さ(後勝ちで連動) ===== */

/** "YYYY-MM-DDTHH:MM[:SS]" の時刻部分を0時からの分に。タイムラインは日付内の分で扱う */
function blockMinutesOf(local: string): number {
  return Number(local.slice(11, 13)) * 60 + Number(local.slice(14, 16));
}

function blockLocalDatetime(date: string, minutes: number): string {
  const hh = String(Math.floor(minutes / 60)).padStart(2, "0");
  const mm = String(minutes % 60).padStart(2, "0");
  return `${date}T${hh}:${mm}:00`;
}

/**
 * 見積りとタイムブロックの長さを同じ値として扱う。最後に触った方が勝つ。
 * - 見積りを変えた(ブロックの終了は触っていない) → 終了時刻 = 開始 + 見積り(その日の24:00で頭打ち)
 * - ブロックを置いた/伸縮した(見積りは触っていない) → 見積り = ブロックの長さ
 * 値が変わらないときは何も書かない(ドラッグ移動を履歴ノイズにしないため)
 */
function syncEstimateWithBlock(
  patch: Partial<TaskInput>,
  existing: TaskRow,
  changes: Record<string, unknown>,
  assign: (column: keyof TaskRow, value: unknown) => void
) {
  // 開始を消した更新(null)は「指定なし」と読まない(消したのに、終わりだけ見積りから作り直していた)
  const start = ("timeBlockStart" in changes ? changes["timeBlockStart"] : existing.timeBlockStart) as string | null;
  if (!start) {
    // 開始を消したら終わりも消す(開始の無い終わりだけが残っていた)
    const end = "timeBlockEnd" in changes ? changes["timeBlockEnd"] : existing.timeBlockEnd;
    if (end) assign("timeBlockEnd", null);
    return;
  }
  const date = start.slice(0, 10);
  const startMin = blockMinutesOf(start);

  const estimateTouched = patch.estimateMin !== undefined;
  const endTouched = patch.timeBlockEnd !== undefined;

  if (estimateTouched && !endTouched) {
    const est = patch.estimateMin;
    if (!est || est <= 0) return; // 見積りを消しただけならブロックはそのまま
    const end = blockLocalDatetime(date, Math.min(startMin + est, 24 * 60));
    if (end !== existing.timeBlockEnd) assign("timeBlockEnd", end);
    return;
  }

  if (endTouched && !estimateTouched) {
    const end = changes["timeBlockEnd"] as string | null;
    if (!end || end.slice(0, 10) !== date) return; // 日付をまたぐブロックは連動対象外
    const duration = blockMinutesOf(end) - startMin;
    if (duration > 0 && duration !== existing.estimateMin) assign("estimateMin", duration);
  }
}

/* ===== 停滞レーダー ===== */

export interface StaleItem {
  kind:
    | "ai_unstarted"
    | "waiting_stale"
    | "claim_expired"
    | "backlog_stale"
    | "ai_backlog"
    | "review_stale"
    | "inbox_stale"
    | "todo_stale";
  task: Task;
}

/**
 * 停滞の束。人間が覚えるのは3つだけにする(細かい種類は説明文に残す)
 * - ai: AIが止まっている / me: 自分が止めている / idle: 放置
 */
export const STALE_BUNDLE: Record<StaleItem["kind"], "ai" | "me" | "idle"> = {
  claim_expired: "ai",
  ai_unstarted: "ai",
  // AI担当を Backlog に置いて止めているのは人間。「AIが止まっている」に入れると次の一手を誤る
  ai_backlog: "me",
  review_stale: "me",
  inbox_stale: "me",
  waiting_stale: "me",
  todo_stale: "idle",
  backlog_stale: "idle",
};

export const STALE_BUNDLE_LABELS: Record<"ai" | "me" | "idle", string> = {
  ai: "AIが止まっている",
  me: "自分が止めている",
  idle: "放置",
};

/** レーダーの並び順(上ほど急ぎ)。上位3件だけがホームに出るので、重い停滞を先に置く */
const STALE_SEVERITY: StaleItem["kind"][] = [
  "claim_expired",
  "review_stale",
  "ai_backlog",
  "ai_unstarted",
  "waiting_stale",
  "inbox_stale",
  "todo_stale",
  "backlog_stale",
];

/** 期限がこの日数以内(または期限なし)のAI委任だけを「未着手の停滞」とみなす */
export const AI_UNSTARTED_DUE_WINDOW_DAYS = 3;

export const STALE_KIND_LABELS: Record<StaleItem["kind"], string> = {
  ai_unstarted: "名指しのAIが24時間着手しない、または締切3日以内のAI委任が未着手",
  claim_expired: "作業中のまま占有が24時間途切れている(次の定期処理で戻す)",
  waiting_stale: "待ちのまま8日以上",
  backlog_stale: "Backlogで14日以上放置",
  ai_backlog: "AI担当なのに Inbox・Backlog にあり、AIから見えない(Todo へ出すとAIが拾う)",
  review_stale: "AIの報告を選ばないまま48時間以上",
  inbox_stale: "Inboxで7日以上未整理",
  todo_stale: "日付なしのTodoで14日以上手付かず",
};

export function staleTasks(): StaleItem[] {
  const db = getDb();
  const now = Date.now();
  const h24 = new Date(now - 24 * 3600_000).toISOString();
  const d14 = new Date(now - 14 * 24 * 3600_000).toISOString();
  // 待ちは週次レビュー(7日ごと)の翌日まで猶予する。5日だと「このまま待つ」と決めた物を毎週蒸し返す
  const d8 = new Date(now - 8 * 24 * 3600_000).toISOString();
  const d7 = new Date(now - 7 * 24 * 3600_000).toISOString();
  const h48 = new Date(now - 48 * 3600_000).toISOString();
  const today = todayStr();
  const dueSoon = addDays(today, AI_UNSTARTED_DUE_WINDOW_DAYS);
  const rows = db
    .select()
    .from(tasks)
    .where(notInArray(tasks.status, ["done", "archived"]))
    .all();
  // 最後に人かAIが触った時刻 = 更新日時と最新コメントの遅い方。
  // 週次の「このまま」や催促はコメントだけを残すので、更新日時だけで測ると判断済みの物を毎週蒸し返す
  // 人間側の停滞(待ち・Backlog・日付なしTodo)は、人間が触ったかで測る。AIのメモで放置が隠れないように
  const lastComment = new Map(
    db
      .select({ taskId: activityLog.taskId, at: sql<string>`max(${activityLog.createdAt})` })
      .from(activityLog)
      // 引くのは開いているタスクの分だけ(閉じた物の履歴まで毎回数えていた。#457)
      .where(
        and(
          eq(activityLog.action, "comment"),
          eq(activityLog.actor, "human"),
          sql`${activityLog.taskId} IN (SELECT id FROM tasks WHERE status NOT IN ('done', 'archived'))`
        )
      )
      .groupBy(activityLog.taskId)
      .all()
      .map((r) => [r.taskId, r.at] as const)
  );
  const touched = (row: TaskRow) => {
    const c = lastComment.get(row.id);
    return c && c > row.updatedAt ? c : row.updatedAt;
  };
  const items: StaleItem[] = [];
  const seen = new Set<string>();
  const push = (kind: StaleItem["kind"], row: TaskRow) => {
    if (seen.has(row.id)) return;
    seen.add(row.id);
    items.push({ kind, task: toApi(row) });
  };
  for (const row of rows) {
    // 完了した後のやり取り(#1816)は、止まった作業ではない。答えが届いて選んでいない物だけ、下の報告待ちで見る
    if (row.talk) continue;
    // 浮上日が未来 = 意図的にその日まで寝かせたタスク。占有や着手の24時間もその日から数える
    // ただし締切が今日以前なら先送りでも止まっている物として扱う(aiView の notDeferred と同じ)
    const overdue = !!row.dueDate && row.dueDate <= today;
    const deferred = !!row.scheduledDate && row.scheduledDate > today && !overdue;
    const since =
      row.scheduledDate && row.scheduledDate <= today
        ? [row.updatedAt, new Date(`${row.scheduledDate}T00:00:00`).toISOString()].sort().at(-1)!
        : row.updatedAt;
    if (
      // AI担当なのにBacklog = next_ai_tasks/start_sessionのどこにも出ず永久に着手されない罠。
      // 浮上日が設定されていれば意図的な寝かせなので除外
      row.assigneeType === "ai" &&
      (row.status === "backlog" || row.status === "inbox") &&
      !(row.scheduledDate && row.scheduledDate > today)
    ) {
      push("ai_backlog", row);
    } else if (
      !deferred &&
      ((row.claimedAt && row.claimedAt < h24 && ["todo", "doing"].includes(row.status)) ||
        // 占有の無いAIの作業中(人間が作業中にした・占有が外れた)も、24時間触られなければ同じ扱い。
        // 報告待ち(#459)は人間の番なので、止まった作業に数えない(Todo へ戻すと報告が消えた)
        (row.assigneeType === "ai" && row.status === "doing" && !claimActive(row) && since < h24 && !isReportPending(row)))
    ) {
      push("claim_expired", row);
    } else if (
      row.assigneeType === "ai" &&
      row.status === "todo" &&
      !isWaitingOn(row) &&
      since < h24 &&
      !claimActive(row) &&
      // 浮上日が未来 = 意図的にその日まで着手しないタスク。未着手ではなく待機中
      !deferred &&
      // 停滞とみなすのは「名指しのAIが来ない」か「締切が3日以内」の時だけ。
      // 共有プールの未着手は止まっているのではなく順番待ちなので、待ち行列として件数だけ出す
      (row.assigneeId !== null || (row.dueDate !== null && row.dueDate <= dueSoon))
    ) {
      push("ai_unstarted", row);
    } else if (["waiting", WAITING_PLACE].includes(placeOf(row)) && touched(row) < d8) {
      push("waiting_stale", row);
    } else if (
      row.status === "backlog" &&
      touched(row) < d14 &&
      !row.scheduledDate &&
      !row.dueDate
    ) {
      push("backlog_stale", row);
    } else if (row.status === "inbox" && row.createdAt < d7) {
      push("inbox_stale", row);
    } else if (
      // 人間側の放置: 日付の無いTodoはホーム下段に沈むので、手付かずが続いたら浮かせる
      row.status === "todo" &&
      row.assigneeType !== "ai" &&
      !row.scheduledDate &&
      !row.dueDate &&
      touched(row) < d14
    ) {
      push("todo_stale", row);
    }
  }
  // 検収待ちの放置(AIのスループットは人間の検収に律速される)
  for (const t of listUnreviewed()) {
    if (t.reportedAt && t.reportedAt < h48 && !seen.has(t.id)) {
      seen.add(t.id);
      items.push({ kind: "review_stale", task: t });
    }
  }
  const rank = (k: StaleItem["kind"]) => STALE_SEVERITY.indexOf(k);
  items.sort(
    (a, b) => rank(a.kind) - rank(b.kind) || a.task.updatedAt.localeCompare(b.task.updatedAt)
  );
  return items;
}

/* ===== AIセッション向けの帰り道: 差し戻し・人間コメント未応答 ===== */

/**
 * 差し戻されたまま再完了していないタスク(最新の検収判断がrejectで、まだ未完了)。
 * AIセッションがstart_sessionで「やり直しが必要な仕事」として受け取るための帰り道
 */
export function listRejectedOpen(): { task: Task; reason: string | null; rejectedAt: string; completedBy: string | null }[] {
  const db = getDb();
  const logs = db
    .select()
    .from(activityLog)
    // 差し戻しの欄に出すのは開いているタスクだけ。閉じたタスクの判断の記録まで毎回読まない(#457)
    .where(and(eq(activityLog.action, "review"), liveTaskLogs()))
    .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
    .all();
  const latest = new Map<string, { result: string; reason: string | null; at: string; completedBy: string | null; humanAssigned: boolean }>();
  for (const log of logs) {
    if (latest.has(log.taskId)) continue;
    try {
      const detail = JSON.parse(log.detail ?? "{}");
      latest.set(log.taskId, {
        result: String(detail.result ?? ""),
        reason: detail.reason ?? null,
        at: log.createdAt,
        completedBy: typeof detail.completedBy === "string" ? detail.completedBy : null,
        humanAssigned: detail.humanAssigned === true,
      });
    } catch {
      // 壊れたdetailは無視
    }
  }
  const rejectedIds = [...latest.entries()].filter(([, v]) => v.result === "reject");
  if (rejectedIds.length === 0) return [];
  const rows = db
    .select()
    .from(tasks)
    .where(
      and(
        inArray(
          tasks.id,
          rejectedIds.map(([id]) => id)
        ),
        inArray(tasks.status, ["todo", "doing"]),
        // 完了する前の差し戻しは、済んでいる(#1816)
        isNull(tasks.talk)
      )
    )
    .all()
    // 人間が引き取った物(担当を人間へ・Backlogへ等)はAIのやり直し対象から外す。
    // ただし人間担当でもAIが完了した物は、完了したAIへ差し戻しを届ける
    .filter((row) => {
      const info = latest.get(row.id)!;
      // やり直して報告し直した物は、人間が選ぶ番(報告待ち。#459)
      if (isReportPending(row)) return false;
      if (row.assigneeType === "ai") return true;
      if (!info.humanAssigned || !(info.completedBy ?? "").startsWith("ai:")) return false;
      // 差し戻しの後に人間が自分で状態を動かした(作業中にした等)人間担当は、人間が引き取った物として外す
      // (完了したAIがまた占有し、人間の作業中を取っていた)
      const humanMoved = db
        .select({ id: activityLog.id })
        .from(activityLog)
        .where(
          and(
            eq(activityLog.taskId, row.id),
            eq(activityLog.action, "status_change"),
            eq(activityLog.actor, "human"),
            gt(activityLog.createdAt, info.at),
            notLike(activityLog.detail, '%"reason":%')
          )
        )
        .get();
      return !humanMoved;
    });
  return rows.map((row) => {
    const info = latest.get(row.id)!;
    return { task: toApi(row), reason: info.reason, rejectedAt: info.at, completedBy: info.completedBy };
  });
}

/** 定型の記録コメント(会話ではない)。種類で判定し、本文の絵文字は見ない */
export function isAutoNote(detail: { text?: string; kind?: string }): boolean {
  return detail.kind === "note";
}

/** ほかのAIが占有中に書いた申し送り(#275)。since より後の物を古い順に */
export function relaysSince(taskId: string, me: Actor, since: string | null): { from: string; text: string; at: string }[] {
  return getDb()
    .select()
    .from(activityLog)
    .where(and(eq(activityLog.taskId, taskId), eq(activityLog.action, "comment"), like(activityLog.detail, '%"relay":true%')))
    .orderBy(asc(activityLog.createdAt), asc(activityLog.id))
    .all()
    .filter((c) => c.actor !== me && (!since || c.createdAt >= since))
    .map((c) => {
      let text = "";
      try {
        text = String(JSON.parse(c.detail ?? "{}").text ?? "");
      } catch {
        // 壊れた記録は本文なしで渡す
      }
      return { from: c.actor, text, at: c.createdAt };
    });
}

/** タスクごとの最新コメント(actor・本文・時刻) */
/**
 * start_session が読む履歴を、まだ動く物(開いているタスク)に絞る(#457)。人間が選ぶ前のAIの報告も、作業中なので入る(#459)。
 * 閉じたタスクの履歴まで毎回読み、履歴が増えるほど重くなっていた(25,000行で1回約1秒・50〜70MB)
 */
const liveTaskLogs = () => sql`${activityLog.taskId} IN (SELECT id FROM tasks WHERE status NOT IN ('done', 'archived'))`;

/** 声の会話の AI が、人間の頼みとして書いた物(#1848)。書き手は AI だが、返事を待つ所では人間の発言と同じに数える */
export const talkPenned = () => and(like(activityLog.actor, "ai:%"), like(activityLog.detail, `%"pen":"${TALK_PEN}"%`));

/** タスクごとの最新コメント。actor は、声の会話の AI が人間の頼みとして書いた物(#1848)も "human" で返す */
export function latestCommentByTask(): Map<string, { actor: string; text: string; at: string; kind?: string; to?: string }> {
  const comments = getDb()
    .select()
    .from(activityLog)
    .where(and(eq(activityLog.action, "comment"), liveTaskLogs()))
    .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
    .all();
  const latestByTask = new Map<string, { actor: string; text: string; at: string; kind?: string; to?: string }>();
  for (const c of comments) {
    if (latestByTask.has(c.taskId)) continue;
    try {
      // 台帳の自動記録(system)と定型記録(📅 締切変更・📣 催促・🔓 共有プールへ・📝 週次の判断)は
      // 会話ではないので「最新コメント」に数えない。数えると人間の指示や回答が埋もれる
      const detail = JSON.parse(c.detail ?? "{}") as { text?: string; kind?: string; to?: unknown; cross?: unknown };
      // 担当でない AI とのやりとり(#1792)は、担当の AI との会話の最後に数えない(担当の返事待ちが消える)
      if (c.actor === SYSTEM_ACTOR || isAutoNote(detail) || detail.cross === true) continue;
      const text = textForAi(detail);
      latestByTask.set(c.taskId, { actor: fromHuman(c.actor, detail) ? "human" : c.actor, text, at: c.createdAt, kind: detail.kind, ...(typeof detail.to === "string" ? { to: detail.to } : {}) });
    } catch {
      // 壊れたコメントは無視
    }
  }
  return latestByTask;
}

/** 「不要なので片付けてよいか」の質問で、人間が選ぶと台帳が Archive する選択肢 */
export { ARCHIVE_OPTION, isArchiveAnswer };
/** 片付けで一緒に取り下げた質問の回答欄 */
export const ARCHIVE_WITHDRAWN = "(取り下げ: Archive したため)";
/** 「自分でやる」で一緒に取り下げた質問の回答欄(#364) */
export const TAKE_BACK_WITHDRAWN = "(取り下げ: 人間が自分でやるため)";
export { TAKE_BACK_OPTION, isTakeBackAnswer };

function parseOptions(options: string | null | undefined): string[] {
  try {
    const v = JSON.parse(options ?? "null");
    return Array.isArray(v) ? v.filter((o): o is string => typeof o === "string") : [];
  } catch {
    return [];
  }
}

/**
 * その質問への回答で台帳が片付けるか。選択肢のある質問は、選択肢に「Archive する」がある時だけ片付ける
 * (「古いログは 削除する/アーカイブする」のような作業の中身を聞く質問で、委任ごと片付いた)。
 * 選択肢の無い質問は、人間がこの語で答えたなら片付ける
 */
export function archivesTask(options: string | null | undefined, answer: string): boolean {
  return archivesWithOptions(parseOptions(options), answer);
}

/** その質問への回答で、台帳が担当を人間に戻すか(#364)。選択肢のある質問は、選択肢に「自分でやる」がある時だけ */
export function takesBackTask(options: string | null | undefined, answer: string): boolean {
  return takesBackWithOptions(parseOptions(options), answer);
}

/**
 * 「Archive する」を選択肢に出した質問への、片付けにならなかった「アーカイブ」を含む回答
 * (「アーカイブして」「Archive する(重複なので)」など)。片付けを望んだ可能性があるので、AIに再開させない
 */
export function looksLikeArchiveRequest(options: string | null | undefined, answer: string): boolean {
  if (archivesTask(options, answer)) return false;
  const opts = parseOptions(options);
  if (!opts.some((o) => o.trim() === ARCHIVE_OPTION)) return false;
  // 片付け以外の選択肢と一致する時だけ印を外す。先頭が「続ける」でも、片付けの語があれば聞き直させる
  // (「続ける必要なし。アーカイブして」で再開していた。曖昧なら聞き直す側に倒す)
  const norm = normalizeAnswer(answer.trim().split("\n")[0] ?? "");
  if (opts.some((o) => o.trim() !== ARCHIVE_OPTION && normalizeAnswer(o) === norm)) return false;
  const head = (answer.trim().split("\n")[0] ?? "").toLowerCase();
  return head.includes("archive") || head.includes("アーカイブ");
}

/**
 * 最新の回答が、片付けを望んだらしい回答のまま(その後に質問し直していない)か。
 * 指示書・ディスパッチ・next_ai_tasks で同じ判定を使う(守りが start_session だけにあった)
 */
export function archiveRequestPending(id: string): boolean {
  const rows = getDb()
    .select()
    .from(questions)
    .where(eq(questions.taskId, id))
    .orderBy(desc(questions.createdAt), desc(questions.id))
    .all();
  const latest = rows[0];
  // 回答者は問わない。重ねた質問の残りをAIが取り下げると、取り下げが最新の回答になり、先の印が消えていた
  // (判断待ちごとの絞り込み episodeArchiveRequest が人間の回答だけを見る)
  if (!latest?.answeredAt) return false;
  // 回答の後に人間が片付け以外の選択肢(「続ける」)と同じ言葉を書き足した時だけ、印を外す
  // (「お願いします」「理由: …」など何を書き足しても外れ、AIが再開していた)
  const others = parseOptions(latest.options).filter((o) => o.trim() !== ARCHIVE_OPTION).map((o) => normalizeAnswer(o));
  const laterNote = getDb()
    .select({ detail: activityLog.detail })
    .from(activityLog)
    .where(and(eq(activityLog.taskId, id), eq(activityLog.action, "comment"), eq(activityLog.actor, "human"), gt(activityLog.createdAt, latest.answeredAt)))
    .all()
    .some((c) => {
      try {
        const d = JSON.parse(c.detail ?? "{}");
        return !d.kind && others.includes(normalizeAnswer(String(d.text ?? "").trim().split("\n")[0] ?? ""));
      } catch {
        return false;
      }
    });
  if (laterNote) return false;
  return episodeArchiveRequest(id);
}

/**
 * 片付けを望んだらしい回答の後に、人間がコメント欄で「Archive する」と書き足したら、その場で片付ける
 * (書き足しても片付かず、AIが再開していた)。片付けたらタスクを返す。コメントは呼び出し側で残さない
 */
export function archiveByFollowUp(id: string, text: string, actor: Actor): Task | null {
  if (actor !== "human" || !isArchiveAnswer(text) || !archiveRequestPending(id)) return null;
  return getDb().transaction(() => {
    addComment(id, text, actor);
    return updateTask(id, { status: "archived" }, actor);
  });
}

/**
 * 今回の判断待ち(最後に判断待ちへ入ってから)に人間が答えた質問のどれかが、片付けを望んだらしい回答か。
 * 最後に答えた1問だけで決めると、重ねた質問に古い順で答えた時に印が消えた
 */
export function episodeArchiveRequest(id: string): boolean {
  const db = getDb();
  const entered = db
    .select({ at: activityLog.createdAt })
    .from(activityLog)
    .where(and(eq(activityLog.taskId, id), eq(activityLog.action, "status_change"), like(activityLog.detail, '%"to":"waiting"%')))
    .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
    .get()?.at;
  return db
    .select()
    .from(questions)
    .where(and(eq(questions.taskId, id), eq(questions.answeredBy, "human"), isNotNull(questions.answeredAt)))
    .all()
    .filter((q) => !entered || (q.answeredAt ?? "") >= entered)
    // 取り下げの記録(「(取り下げ: Archive したため)」など)は回答ではない(文言の archive で印が付いた)
    .filter((q) => !(q.answer ?? "").startsWith("(取り下げ"))
    .some((q) => looksLikeArchiveRequest(q.options, q.answer ?? ""));
}

/** 選択肢の頭に付ける記号。NFKC の後に当てる(全角の「Ａ．」は「A.」、「①」は「1」になる) */
const OPTION_LABEL = /^(?:[(\[【〔]\s*(?:案\s*)?[a-z0-9]{1,2}\s*案?\s*[)\]】〕]|(?:案\s*)?[a-z]\s*案?\s*(?:[.:、,)]|\s)|(?:案\s*)?\d{1,2}\s*案?\s*[.:、,)]?)\s*/iu;

/**
 * 片付けの選択肢と紛らわしい書き方か(「Archiveする」「アーカイブする」「archive」「Archive する(不要なので)」)。
 * 押しても片付かず、作業の中身の選択肢とも見分けられないので、質問の受付で断る
 */
export function ambiguousArchiveOption(option: string): boolean {
  if (option.trim() === ARCHIVE_OPTION) return false;
  // 頭の記号(「A.」「1)」「①」「【A】」「A案:」)は外して判定する。
  // 「A. Archive する(推奨)」が受付を通り、選んでも片付かなかった(#335)
  const head = normalizeAnswer(option.normalize("NFKC").trim().replace(OPTION_LABEL, ""));
  const archive = normalizeAnswer(ARCHIVE_OPTION);
  // 「Archive する」の後に作業の語が続く物(「Archive するファイルを選び直す」)は通す。括弧の理由が続く物は断る
  if (head === archive || (head.startsWith(archive) && /^[(（]/u.test(head.slice(archive.length)))) return true;
  // 片付けの語と動詞だけの物も紛らわしい(「アーカイブしておく」「Archive へ」)。
  // 「アーカイブ形式(zip)で保存」「Archive しない」のような作業の中身・否定は通す(断りすぎていた)
  // タスクそのものを片付ける言い方(「このタスクをアーカイブする」「アーカイブをお願いします」)も断る
  if (/^(この|本|当)?(タスク|委任|これ)を?(archive|アーカイブ)(する|して|しておく|します|してください)?$/u.test(head)) return true;
  if (/^archive(を)?(お願いします|お願い|してください|希望)$/u.test(head)) return true;
  if (!head.startsWith("archive")) return false;
  const rest = head.slice("archive".length).replace(/[(（].*$/u, "");
  return /^(する|して|しておく|します|しよう|へ|に|へ移す|に移す|へ入れる|に入れる|にする|済み|済|)$/u.test(rest);
}

/**
 * 担当を戻す選択肢と紛らわしい書き方か(「A. 自分でやる」「1) 自分でやる」)。頭の記号が付くと、
 * 選んでも「自分でやる」と読めず担当が戻らないので、質問の受付で断る(#364。#335 の片付けと同じ)
 */
export function ambiguousTakeBackOption(option: string): boolean {
  if (isTakeBackAnswer(option)) return false;
  return isTakeBackAnswer(option.normalize("NFKC").trim().replace(OPTION_LABEL, ""));
}

/** そのタスクの最新の完了報告の時刻 */
export function latestReportAt(id: string): string | null {
  return (
    getDb()
      .select({ at: activityLog.createdAt })
      .from(activityLog)
      .where(and(eq(activityLog.taskId, id), eq(activityLog.action, "comment"), like(activityLog.detail, '%"kind":"report"%')))
      .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
      .get()?.at ?? null
  );
}

/** 予定日を最後に変えた時刻(作った時のまま変えていなければ null) */
export function lastScheduleChangeAt(id: string): string | null {
  return (
    getDb()
      .select({ at: activityLog.createdAt })
      .from(activityLog)
      .where(and(eq(activityLog.taskId, id), eq(activityLog.action, "update"), like(activityLog.detail, '%"scheduledDate"%')))
      .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
      .get()?.at ?? null
  );
}

/** タスクごとの最新の差し戻しのコメント(本文と時刻) */
export function latestRejectionByTask(): Map<string, { text: string; at: string }> {
  const rows = getDb()
    .select()
    .from(activityLog)
    .where(and(eq(activityLog.action, "comment"), like(activityLog.detail, '%"kind":"reject"%'), liveTaskLogs()))
    .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
    .all();
  const map = new Map<string, { text: string; at: string }>();
  for (const r of rows) {
    if (map.has(r.taskId)) continue;
    try {
      map.set(r.taskId, { text: String(JSON.parse(r.detail ?? "{}").text ?? ""), at: r.createdAt });
    } catch {
      // 壊れた記録は飛ばす
    }
  }
  return map;
}

/**
 * タスクごとに、AIの最後の発言より後に人間が書いたコメント(古い順)。
 * 連投された指示・重ねた質問の回答を、最新1件だけでなくすべてAIへ届けるために使う
 */
export function humanThreadByTask(): {
  threads: Map<string, { text: string; at: string; kind?: string; voiced?: true }[]>;
  omitted: Map<string, number>;
} {
  // AIの発言だけでなく、AIの着手・状態の移動(質問・作業中にする)も区切りにする
  // (作業中にして受け取った古い回答が、次の回答と一緒に並んでいた)
  const comments = getDb()
    .select()
    .from(activityLog)
    // 他のセッションの claim は区切りにしない(取って止まっただけのセッションが、前の指示を「読んだ」ことになっていた)
    .where(and(inArray(activityLog.action, ["comment", "status_change"]), liveTaskLogs()))
    .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
    .all();
  const threads = new Map<string, { text: string; at: string; kind?: string; voiced?: true }[]>();
  const omitted = new Map<string, number>();
  const closed = new Set<string>();
  for (const c of comments) {
    if (closed.has(c.taskId)) continue;
    if (c.action !== "comment") {
      if (c.actor.startsWith("ai:")) closed.add(c.taskId);
      continue;
    }
    let detail: { text?: string; kind?: string; cross?: boolean } = {};
    try {
      detail = JSON.parse(c.detail ?? "{}");
    } catch {
      continue;
    }
    // cross: 担当でない AI とのやりとり(#1792)
    if (c.actor === SYSTEM_ACTOR || isAutoNote(detail) || detail.cross) continue;
    // クローンの答え(#1261 の段3)は、人間の答えと同じに届ける(区切りにしない)
    if (!fromHuman(c.actor, detail) && !(c.actor === CLONE_ACTOR && detail.kind === "answer")) {
      closed.add(c.taskId);
      continue;
    }
    const list = threads.get(c.taskId) ?? [];
    // 新しい20件まで。超えた分は件数だけ返す(古い指示が黙って落ちていた)
    if (list.length < 20) list.unshift({ text: textForAi(detail), at: c.createdAt, kind: detail.kind, ...(voiced(detail) ? { voiced: true as const } : {}) });
    else omitted.set(c.taskId, (omitted.get(c.taskId) ?? 0) + 1);
    threads.set(c.taskId, list);
  }
  return { threads, omitted };
}

/**
 * 人間の回答を受け取ったまま、AIがまだ再開していないAI担当タスク。
 * 回答で判断待ちから todo に戻ったタスクは、delegatedTodo に埋もれると回答が読まれない
 */
export function listAnswered(onlyTaskId?: string): {
  task: Task;
  answer: string;
  answeredAt: string;
  askedBy: string | null;
  followUp?: string;
  archiveRequested?: true;
  /** 最新の答えがクローンの答え(#1261 の段3)の時だけ "clone"。人間の答えとは分けて読む(本番に出す許可には数えない) */
  answeredBy?: "clone";
}[] {
  const db = getDb();
  // onlyTaskId: 1件だけ確かめる時(update_task)。全タスクの人間のコメントを読まずに済ませる(#457)
  // 各タスクの最新の回答。回答の後に人間が補足を書いても、回答は回答として届ける(補足は followUp に添える)。
  // 回答の後に質問したAI自身がコメントしていれば受け取り済み(別のAIのコメントや人間のメモでは決めない)
  const answers = new Map<string, { actor: string; text: string; at: string; followUp?: string }>();
  // クローンの答え(#1261 の段3。actor = clone)も、人間の答えと同じに届ける。どちらが答えたかは actor で分かる
  const humanComments = db
    .select()
    .from(activityLog)
    .where(
      and(
        eq(activityLog.action, "comment"),
        or(inArray(activityLog.actor, ["human", CLONE_ACTOR]), talkPenned()),
        onlyTaskId ? eq(activityLog.taskId, onlyTaskId) : liveTaskLogs()
      )
    )
    .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
    .all();
  const followUps = new Map<string, { text: string; at: string }[]>();
  for (const c of [...humanComments].reverse()) {
    if (c.actor === CLONE_ACTOR) continue;
    try {
      const detail = JSON.parse(c.detail ?? "{}") as { text?: string; kind?: string };
      if (detail.kind) continue;
      const list = followUps.get(c.taskId) ?? [];
      list.push({ text: textForAi(detail), at: c.createdAt });
      followUps.set(c.taskId, list);
    } catch {
      // 壊れたコメントは無視
    }
  }
  for (const c of humanComments) {
    if (answers.has(c.taskId)) continue;
    try {
      const detail = JSON.parse(c.detail ?? "{}") as { text?: string; kind?: string };
      if (detail.kind !== "answer") continue;
      // 回答の後に人間が書いた補足(種類なし)を古い順にすべて添える。最後の1件だけだと前提が落ちる
      const notes = followUps.get(c.taskId)?.filter((f) => f.at > c.createdAt).map((f) => f.text) ?? [];
      const followUp = notes.length ? notes.join("\n") : undefined;
      answers.set(c.taskId, { actor: c.actor, text: String(detail.text ?? ""), at: c.createdAt, followUp });
    } catch {
      // 壊れたコメントは無視
    }
  }
  const latest = [...answers.entries()];
  if (latest.length === 0) return [];
  const map = new Map(latest);
  // 回答した質問を誰が出したか。人間担当のタスクに質問したAIにも、回答を届けるために使う
  const askedBy = new Map<string, string>();
  const lastAnswer = new Map<string, { answer: string; options: string | null; answeredAt: string | null }>();
  for (const q of db
    .select({ taskId: questions.taskId, askedBy: questions.askedBy, answer: questions.answer, options: questions.options, answeredAt: questions.answeredAt })
    .from(questions)
    .where(
      and(
        inArray(questions.taskId, latest.map(([id]) => id)),
        isNotNull(questions.answeredAt),
        // 取り下げた質問は回答ではない(後の質問を手で取り下げると、古い回答がその質問者に出ていた)
        notLike(questions.answer, "(取り下げ%")
      )
    )
    .orderBy(asc(questions.answeredAt), asc(questions.id))
    .all()) {
    askedBy.set(q.taskId, q.askedBy);
    lastAnswer.set(q.taskId, { answer: q.answer ?? "", options: q.options, answeredAt: q.answeredAt });
  }
  // 質問者がその後に出した質問(回答を読んで再開し、重ねて聞いた=受け取った。人間の移動で更新者が上書きされても残る)
  const askedTimes = new Map<string, { askedBy: string; at: string }[]>();
  for (const q of db
    .select({ taskId: questions.taskId, askedBy: questions.askedBy, at: questions.createdAt })
    .from(questions)
    .where(inArray(questions.taskId, latest.map(([id]) => id)))
    .all()) {
    const list = askedTimes.get(q.taskId) ?? [];
    list.push({ askedBy: q.askedBy, at: q.at });
    askedTimes.set(q.taskId, list);
  }
  const aiComments = new Map<string, { actor: string; at: string }[]>();
  for (const c of db
    .select({ taskId: activityLog.taskId, actor: activityLog.actor, at: activityLog.createdAt })
    .from(activityLog)
    .where(and(eq(activityLog.action, "comment"), like(activityLog.actor, "ai:%"), inArray(activityLog.taskId, latest.map(([id]) => id))))
    .all()) {
    const list = aiComments.get(c.taskId) ?? [];
    list.push({ actor: c.actor, at: c.at });
    aiComments.set(c.taskId, list);
  }
  return db
    .select()
    .from(tasks)
    .where(
      and(
        inArray(
          tasks.id,
          latest.map(([id]) => id)
        ),
        // 回答で質問前の置き場(他者待ち・Backlog・Inbox)へ戻った物にも、回答はAIへ届ける
        inArray(tasks.status, ["todo", "doing", "waiting_ext", "backlog", "inbox"])
      )
    )
    .all()
    // 報告待ち(#459)は人間が選ぶ番。質問したのと別の AI(受付の親など)が引き取って報告すると、済んだ回答が出続けた(#1665)
    .filter((row) => !isReportPending(row))
    // 完了する前の回答は、済んでいる(#1816)
    .filter((row) => map.get(row.id)!.at > (readTalk(row.talk)?.at ?? ""))
    // AI担当か、AIが質問した人間担当のタスク
    .filter((row) => row.assigneeType === "ai" || (askedBy.get(row.id) ?? "").startsWith("ai:"))
    // 「Archive する」の回答は台帳が片付けて済ませた。人間が片付けを取り消した後に、古い指示として届けない
    .filter((row) => {
      const last = lastAnswer.get(row.id);
      return !last || !archivesTask(last.options, last.answer);
    })
    // 回答後に質問したAIが触っていれば(コメント・claim・doing化など)受け取り済みとみなす。
    // 質問者が分からない古い記録は、どのAIでもよい
    .filter((row) => {
      const at = map.get(row.id)!.at;
      const asker = askedBy.get(row.id);
      const isAsker = (a: string | null) => !!a && (asker ? a === asker : a.startsWith("ai:"));
      const replied = (aiComments.get(row.id) ?? []).some((c) => c.at > at && isAsker(c.actor));
      const touched = isAsker(row.updatedBy) && row.updatedAt > at;
      // 今の占有に加えて、回答の後の claim の記録も見る(受け取って claim した後に手を引くと、同じ回答がまた出た)
      const claimed =
        (!!row.claimedAt && row.claimedAt > at && isAsker(row.claimedBy)) ||
        (!!asker && (lastClaimAt(row.id, asker) ?? "") > at);
      // 比べる時刻は質問の表どうし(回答した質問の回答時刻と、後の質問の作成時刻)
      const answeredAt = lastAnswer.get(row.id)?.answeredAt;
      const askedAgain = !!answeredAt && (askedTimes.get(row.id) ?? []).some((q) => q.at > answeredAt && isAsker(q.askedBy));
      return !replied && !touched && !claimed && !askedAgain;
    })
    .map((row) => {
      const info = map.get(row.id)!;
      return {
        task: toApi(row),
        answer: info.text,
        answeredAt: info.at,
        askedBy: askedBy.get(row.id) ?? null,
        ...(info.actor === CLONE_ACTOR ? { answeredBy: "clone" as const } : {}),
        ...(info.followUp ? { followUp: info.followUp } : {}),
        // 「Archive する」を出した質問に、片付けにならない言い回しで答えた(片付けを望んだ可能性がある)
        ...(archiveRequestPending(row.id) ? { archiveRequested: true as const } : {}),
      };
    });
}

/**
 * 人間の最新コメントにAIがまだ応答していない未完了タスク。
 * 「人間→AIへの確認」の往復をアプリ側の判定で閉じる(AI側の自前判定を不要にする)
 */
export function listNeedsResponse(
  /** start_session が作り済みの表。同じ全履歴を2度読まない(#457) */
  pre?: { latest: ReturnType<typeof latestCommentByTask>; thread: ReturnType<typeof humanThreadByTask>; sent?: ReturnType<typeof pendingSends> }
): {
  task: Task;
  comment: string;
  commentAt: string;
  comments?: string[];
  omittedComments?: number;
  /** 返事を待つ人間のコメントの件数(省いた古い物を含む。#814) */
  commentCount: number;
  /** 人間の担当のタスクで、急ぎの知らせ(#877)の後に人間が返した。知らせたAI(32回目) */
  alertedBy?: string;
  /** 人間がこの AI あてに送った(#1754・#1777・#1792)。人間の担当・完了・ほかの AI の担当のタスクでも、送り先にだけ届ける */
  sentTo?: string;
}[] {
  const db = getDb();
  const latestByTask = pre?.latest ?? latestCommentByTask();
  // 差し戻しは rejected、質問の回答・取り下げは質問ループが専用経路なので二重掲載しない。
  // 定型記録(kind=note)は latestCommentByTask の時点で除いてある
  const humanLatest = [...latestByTask.entries()].filter(
    ([, v]) => v.actor === "human" && !["reject", "answer", "withdraw"].includes(v.kind ?? "")
  );
  // 送り先を選んで送った物(#1792)は、送り先ごとに、その AI が返すまで届ける
  const sent = pre?.sent ?? pendingSends();
  const sentRows = sent.length ? new Map(db.select().from(tasks).where(inArray(tasks.id, [...new Set(sent.map((p) => p.taskId))])).all().map((r) => [r.id, r])) : null;
  const sends = sent.flatMap((p) => {
    const row = sentRows?.get(p.taskId);
    return row ? [{ task: toApi(row), comment: p.text, commentAt: p.at, comments: p.texts, commentCount: p.texts.length, sentTo: `ai:${p.to}` }] : [];
  });
  if (humanLatest.length === 0) return sends;
  const { threads, omitted } = pre?.thread ?? humanThreadByTask();
  // 質問の答えを待っている間に、声の会話で届いた頼み(#1848)。答えを待たずに、質問した AI に届ける。
  // 人間が画面で書いた物は、今までどおり、質問の答えと一緒に読む
  const asks = humanLatest.filter(([id, v]) => !v.to && (threads.get(id) ?? []).some((c) => !c.kind && c.voiced)).map(([id]) => id);
  if (asks.length) {
    const askers = openAskers(asks);
    for (const row of db.select().from(tasks).where(and(inArray(tasks.id, asks), eq(tasks.status, "waiting"))).all()) {
      const by = askers.get(row.id);
      const texts = threads.get(row.id)!.filter((c) => !c.kind).map((c) => c.text);
      if (by?.startsWith("ai:")) sends.push({ task: toApi(row), comment: texts.at(-1)!, commentAt: latestByTask.get(row.id)!.at, comments: texts, commentCount: texts.length, sentTo: by });
    }
  }
  // 急ぎの知らせの後に人間が返した物(32回目)。人間の担当でも、知らせたAIにだけ届ける(aiView の needsResponse)
  const alerts = latestAlertByTask();
  const alertReplied = humanLatest.filter(([id, v]) => !v.to && repliesToAlert(alerts.get(id), v.at)).map(([id]) => id);
  const rows = db
    .select()
    .from(tasks)
    .where(
      and(
        inArray(
          tasks.id,
          humanLatest.map(([id]) => id)
        ),
        // 判断待ちは「回答まで触らない」。質問中のコメントは回答の経路(質問箱)で扱う。
        // 報告待ち(#459)への人間の確認は、選ぶ前の会話なので返信を求める(報告待ちは作業中なので、この条件に入る)
        notInArray(tasks.status, ["done", "archived", "waiting"]),
        // 人間担当タスクへのコメントは、送り先(to)の無い物は自分用メモ。送り先のある物は、上の sends が届ける(#1777・#1792)。
        // ただしAIが報告した報告待ちへの確認は、人間担当でも報告したAIへ届ける。
        // 急ぎの知らせの後の返事も、知らせたAIへ届ける(32回目)
        or(
          eq(tasks.assigneeType, "ai"),
          and(reportPendingWhere(), like(tasks.reportedBy, "ai:%")),
          alertReplied.length ? inArray(tasks.id, alertReplied) : undefined
        )
      )
    )
    .all();
  const infoMap = new Map(humanLatest);
  // 完了した後のやり取り(#1816)で、送り先を選んで送った物は、上の sends が届ける
  const general = rows.filter((row) => !(row.talk && infoMap.get(row.id)?.to)).map((row) => {
    const info = infoMap.get(row.id)!;
    // 連投された指示はすべて渡す(最新1件だけだと、前の指示が検収で初めて見つかった)。
    // 1件の時も comments に入れ、件数を添える(#814。comment だけを読む見張りが、前の2件を読み落とした)
    const all = (threads.get(row.id) ?? []).filter((c) => !c.kind).map((c) => c.text);
    const more = omitted.get(row.id);
    // AI担当と報告待ちは今までどおりの届け先。それ以外(人間の担当)は知らせたAIにだけ届ける
    const mine = row.assigneeType !== "ai" && !isReportPending(row);
    const alertedBy = mine && repliesToAlert(alerts.get(row.id), info.at) ? alerts.get(row.id)!.actor : undefined;
    return {
      task: toApi(row),
      comment: info.text,
      commentAt: info.at,
      ...(all.length > 0 ? { comments: all } : {}),
      ...(more ? { omittedComments: more } : {}),
      commentCount: Math.max(all.length, 1) + (more ?? 0),
      ...(alertedBy ? { alertedBy } : {}),
    };
  });
  return [...general, ...sends];
}

/**
 * 作業用の子のセッションが着手中のタスク(#814 の C)。子は「親の名前-札」と名乗る(例: claude-code:haruki-work)。
 * 受付をする親のセッションは、長い作業を子に任せる。親が同じタスクに手を出さないよう、start_session で見せる
 */
export function workerClaims(parent: Actor): { seq: number | null; title: string; claimedBy: string; claimedAt: string | null }[] {
  if (!parent.startsWith("ai:")) return [];
  const prefix = `${parent}-`;
  return getDb()
    .select()
    .from(tasks)
    .where(and(like(tasks.claimedBy, `${prefix}%`), notInArray(tasks.status, ["done", "archived"])))
    .all()
    .filter((t) => t.claimedBy!.startsWith(prefix) && claimActive(t))
    .map((t) => ({ seq: t.seq, title: t.title, claimedBy: t.claimedBy!, claimedAt: t.claimedAt }));
}

/* ===== タグ集計(サイドバーのピン留め用) ===== */

export function topTags(limit = 8): { tag: string; count: number }[] {
  const rows = getDb()
    .select({ tags: tasks.tags })
    .from(tasks)
    .where(notInArray(tasks.status, ["done", "archived"]))
    .all();
  const counter = new Map<string, number>();
  for (const row of rows) {
    for (const tag of parseJsonArray(row.tags)) {
      counter.set(tag, (counter.get(tag) ?? 0) + 1);
    }
  }
  return [...counter.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([tag, count]) => ({ tag, count }));
}

/**
 * 担当に選べるAIセッション(例: claude-code:haruki)。これまで書き込んだことのあるAIと、
 * 名指しされたことのあるAIを、最近動いた順に返す(担当AIを文字で打たせないため)
 */
export function knownAiSessions(limit = 20): { id: string; lastAt: string | null }[] {
  const db = getDb();
  const wrote = db
    .select({ actor: activityLog.actor, lastAt: sql<string>`max(${activityLog.createdAt})` })
    .from(activityLog)
    .where(and(like(activityLog.actor, "ai:%"), sql`${activityLog.actor} != 'ai:unknown'`))
    .groupBy(activityLog.actor)
    .all();
  const named = db
    .selectDistinct({ id: tasks.assigneeId })
    .from(tasks)
    .where(and(eq(tasks.assigneeType, "ai"), isNotNull(tasks.assigneeId)))
    .all();
  const lastAt = new Map<string, string | null>();
  for (const w of wrote) lastAt.set(w.actor.slice(3), w.lastAt);
  for (const n of named) if (n.id && !lastAt.has(n.id)) lastAt.set(n.id, null);
  return [...lastAt.entries()]
    // 展開されなかった名乗り(claude-code:${USER} など)は、担当に選べる名前ではない
    .filter(([id]) => id.trim() !== "" && !id.includes("${"))
    .sort((a, b) => (b[1] ?? "").localeCompare(a[1] ?? "") || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([id, at]) => ({ id, lastAt: at }));
}

export function exportAll() {
  const db = getDb();
  return {
    exportedAt: nowIso(),
    tasks: db.select().from(tasks).all().map(toApi),
    activity: db.select().from(activityLog).all(),
    // バックアップとして完全にする: 質問(判断記録)と通知台帳(復元後の再送防止)
    questions: db.select().from(questions).all(),
    notificationLog: db.select().from(notificationLog).all(),
    taskDeps: db.select().from(taskDeps).all(),
    dayNotes: db.select().from(dayNotes).all(),
    referenceItems: db.select().from(referenceItems).all(),
    referenceUses: db.select().from(referenceUses).all(),
  };
}

export { OPEN_STATUSES, TASK_STATUSES };

/**
 * AIの完了(MCP の complete_task と REST の PATCH status=done の共通の入口)。
 * 報告は必須。先に状態を移し(占有の判定を含む)、通った時だけ報告を残す(拒否されたセッションの偽の報告を残さない)。
 * 着手した後に人間が書いた指示へAIが返していなければ、unreadHumanComment として返す(完了は止めない。止めるかは D8)
 */
/**
 * 今回の作業の着手時刻。claim か作業中への移動の記録のうち、最後に作業から離れた
 * (Todo・判断待ち・完了などへ移った)後の最も早い物。claim の後に作業中へ移した時は claim の時刻
 */
/**
 * 委任に添える「人間が黙って動かした」印。答えずに質問を取り下げた・AIの完了を差し戻しでなく取り消した。
 * どちらも理由が無く、AIは同じ質問を繰り返したり、何を直すか分からないまま作り直したりした
 */
export function silentHumanTurn(id: string): { withdrawnQuestion?: string; completionReverted?: true; archiveReverted?: true } {
  const db = getDb();
  const out: { withdrawnQuestion?: string; completionReverted?: true; archiveReverted?: true } = {};
  const q = db.select().from(questions).where(eq(questions.taskId, id)).orderBy(desc(questions.createdAt), desc(questions.id)).get();
  // 取り下げの後にAIが発言・着手・完了していれば、もう受け止めた(済んだ取り下げの印が差し戻しの欄に出ていた)
  if (q?.answeredBy === "human" && q.answer === "(取り下げ: 状態を手で変更)") {
    // 取り下げた移動(人間が判断待ちから動かした記録)より後の、AIの記録を探す
    const withdrawMove = db
      .select({ id: activityLog.id })
      .from(activityLog)
      .where(
        and(
          eq(activityLog.taskId, id),
          eq(activityLog.action, "status_change"),
          eq(activityLog.actor, "human"),
          like(activityLog.detail, '%"from":"waiting"%')
        )
      )
      .orderBy(desc(activityLog.id))
      .get();
    const handled =
      withdrawMove &&
      db
        .select({ id: activityLog.id })
        .from(activityLog)
        .where(
          and(
            eq(activityLog.taskId, id),
            // 受け止めるのは質問したAIだけ(別のAIの「了解です」で印が消えた)
            eq(activityLog.actor, q.askedBy),
            inArray(activityLog.action, ["comment", "status_change"]),
            gt(activityLog.id, withdrawMove.id)
          )
        )
        .get();
    // 取り下げの後にどのAIでも完了・報告していれば、その作業で済んだ(別のセッションの差し戻しに、古い印が出続けた)。
    // AIの報告は完了にしないので(#459)、報告の記録で見る
    const completedAfter =
      withdrawMove &&
      db
        .select({ id: activityLog.id })
        .from(activityLog)
        .where(
          and(
            eq(activityLog.taskId, id),
            like(activityLog.actor, "ai:%"),
            or(
              and(eq(activityLog.action, "status_change"), like(activityLog.detail, '%"to":"done"%')),
              and(eq(activityLog.action, "comment"), like(activityLog.detail, '%"kind":"report"%'))
            ),
            gt(activityLog.id, withdrawMove.id)
          )
        )
        .get();
    if (!handled && !completedAfter) out.withdrawnQuestion = q.text;
  }
  const lastMove = db
    .select()
    .from(activityLog)
    .where(and(eq(activityLog.taskId, id), eq(activityLog.action, "status_change")))
    .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
    .get();
  try {
    const d = JSON.parse(lastMove?.detail ?? "{}");
    // 人間が「Archive する」で片付けた後に戻した: 続けるかを1問で確かめさせる
    // 片付けで取り下がった質問は飛ばし、片付けた回答を見る(コメント欄で答えて重ねた質問が取り下がると、印が出なかった)
    const archivedBy = db
      .select()
      .from(questions)
      .where(and(eq(questions.taskId, id), isNotNull(questions.answeredAt), sql`${questions.answer} != ${ARCHIVE_WITHDRAWN}`))
      .orderBy(desc(questions.answeredAt), desc(questions.id))
      .get();
    if (
      lastMove?.actor === "human" &&
      d.from === "archived" &&
      archivedBy?.answeredBy === "human" &&
      archivesTask(archivedBy.options, archivedBy.answer ?? "")
    ) {
      out.archiveReverted = true;
    }
    if (lastMove?.actor === "human" && d.from === "done" && !d.reason) {
      // 取り消した完了をAIがしていた時だけ付ける(人間が自分の完了を取り消しても付いていた)
      const completion = db
        .select()
        .from(activityLog)
        .where(
          and(
            eq(activityLog.taskId, id),
            eq(activityLog.action, "status_change"),
            like(activityLog.detail, '%"to":"done"%'),
            // 同じミリ秒の記録は、書いた順(id)で前後を決める(完了と取り消しが同じ時刻だと印が出ず、CI で落ちた)
            or(
              lt(activityLog.createdAt, lastMove.createdAt),
              and(eq(activityLog.createdAt, lastMove.createdAt), lt(activityLog.id, lastMove.id))
            )
          )
        )
        .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
        .get();
      // 人間が「完了にする」を選んだAIの報告も、AIの完了に数える(移動の記録に報告したAIが残る。#459)
      const by = (() => {
        try {
          return String(JSON.parse(completion?.detail ?? "{}").reportedBy ?? "");
        } catch {
          return "";
        }
      })();
      if (completion?.actor.startsWith("ai:") || by.startsWith("ai:")) out.completionReverted = true;
    }
  } catch {
    // 壊れた記録は飛ばす
  }
  return out;
}

/**
 * 指定の時刻より後に人間が書いた指示(種類なし)のうち、その後にAIが返していない物(古い順)。
 * 差し戻しの欄に添える(作業中に書かれて返事の無い指示が、差し戻しの時に届かなかった)
 */
/**
 * 前のセッション(落ちた・手を引いた・戻された)への指示で、まだどのAIも返していない物。
 * 引き継いだセッションの作業中の欄に添える(着手より前の指示は見えず、読まないまま完了した)
 */
export function priorSessionInstructions(id: string, me: string, start: string | null): string[] {
  if (!start) return [];
  const row = getDb().select().from(tasks).where(eq(tasks.id, id)).get();
  if (!row) return [];
  const from = unreadStart(row, start);
  return from < start ? unrepliedInstructions(id, from, start) : [];
}

/**
 * 作業が手放された最後の時刻(自動の戻し・占有だけ外した記録・作業中から Todo などへ戻した記録)。
 * 手放された作業の返事は、引き継いだ側の区切りや返事に数えない
 */
function lastReleaseAt(id: string, after: string | null, before: string | null): string | undefined {
  return getDb()
    .select({ at: activityLog.createdAt, action: activityLog.action, detail: activityLog.detail })
    .from(activityLog)
    .where(
      and(
        eq(activityLog.taskId, id),
        inArray(activityLog.action, ["release", "unclaim", "status_change"]),
        after ? gt(activityLog.createdAt, after) : undefined,
        before ? lt(activityLog.createdAt, before) : undefined
      )
    )
    .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
    .all()
    .find((l) => {
      if (l.action !== "status_change") return true;
      try {
        const d = JSON.parse(l.detail ?? "{}");
        // 報告への人間の判断(差し戻し・自分で続ける)は、AIが手放したのではない(#459 で作業中から戻すようになった)
        return d.from === "doing" && ["todo", "backlog", "inbox"].includes(d.to) && d.reason !== "reject" && d.reason !== "takeover";
      } catch {
        return false;
      }
    })?.at;
}

/**
 * 読み落としを探す起点。着手より前の、AIの最後の発言(どのセッション・同じ名前の再起動でも)。
 * AIの発言が無ければ、AI担当は起票の時刻から(着手前に書いた指示も届ける)、人間担当は着手から(古い自分用メモを拾わない)
 */
function unreadStart(row: TaskRow, since: string): string {
  // 手を引いた・自動で戻された前の作業の返事は、引き継いだ側の区切りにしない
  // (受け取りだけ返して手放した指示が、引き継いだ側に届かず自動承認で閉じた)
  const lastRelease = lastReleaseAt(row.id, null, since);
  const aiComments = getDb()
    .select({ at: activityLog.createdAt, actor: activityLog.actor, detail: activityLog.detail })
    .from(activityLog)
    .where(
      and(
        eq(activityLog.taskId, row.id),
        like(activityLog.actor, "ai:%"),
        eq(activityLog.action, "comment"),
        lt(activityLog.createdAt, since)
      )
    )
    .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
    .all()
    .filter((c) => {
      try {
        const d = JSON.parse(c.detail ?? "{}");
        // 声の会話の AI が横から書いた物(#1848)は、作業していた AI の返事ではない
        return d.kind !== "withdraw" && d.kind !== "note" && !fromHuman(c.actor, d) && !isAsideNote(c.actor, d);
      } catch {
        return false;
      }
    })
    .map((c) => c.at);
  const afterRelease = aiComments.find((at) => !lastRelease || at > lastRelease);
  if (afterRelease) return afterRelease;
  // 手放された作業の返事を飛ばし、その作業の着手より前の返事を区切りにする。無ければ手放された作業の着手から
  const releasedStart = lastRelease ? startedAt(row.id, lastRelease) : null;
  const beforeReleased = releasedStart ? aiComments.find((at) => at < releasedStart) : undefined;
  if (beforeReleased) return beforeReleased;
  if (row.assigneeType !== "ai") return releasedStart && releasedStart < since ? releasedStart : since;
  // 起票の時刻は履歴の記録から取る(比べる相手と同じ表の時刻にそろえる)
  const created = getDb()
    .select({ at: activityLog.createdAt })
    .from(activityLog)
    .where(eq(activityLog.taskId, row.id))
    .orderBy(asc(activityLog.createdAt), asc(activityLog.id))
    .get()?.at;
  return created && created < since ? created : since;
}

export function unrepliedInstructions(id: string, since: string | null, until?: string | null): string[] {
  if (!since) return [];
  const rows = getDb()
    .select()
    .from(activityLog)
    .where(and(eq(activityLog.taskId, id), eq(activityLog.action, "comment"), gt(activityLog.createdAt, since)))
    .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
    .limit(50)
    .all();
  // 手を引いた・自動で戻された作業の返事は、返事に数えない(受け取りだけ返して手放した指示が、引き継いだ側から消えた)
  const releasedAt = lastReleaseAt(id, since, until ?? null);
  const out: string[] = [];
  for (const c of rows) {
    let d: { text?: string; kind?: string; cross?: boolean } = {};
    try {
      d = JSON.parse(c.detail ?? "{}");
    } catch {
      continue;
    }
    // 担当でない AI とのやりとり(#1792)
    if (d.cross) continue;
    // 区切りより後の記録は飛ばす。人間の指摘は別の欄で届け、AIの返信(検収中の確認への返事など)は
    // 作業中の指示への返事ではない(返したと見なし、作業中の指示が差し戻しの欄から消えた)
    if (until && c.createdAt > until) continue;
    if (c.actor === SYSTEM_ACTOR || d.kind === "note" || d.kind === "report" || d.kind === "withdraw") continue;
    const human = fromHuman(c.actor, d);
    if (!human && c.actor.startsWith("ai:")) {
      if (releasedAt && c.createdAt < releasedAt) continue;
      break; // AIが返した。それより前は読んだ物とする
    }
    if (human && !d.kind) out.unshift(textForAi(d));
  }
  return out;
}

/** 作業に効く欄のうち、指定の時刻より後に人間が書き換えた物(欄の名前) */
const WORK_FIELDS = ["title", "acceptance", "description", "dueDate", "links"] as const;
export function humanChangesSince(id: string, since: string | null): string[] {
  if (!since) return [];
  const found = new Set<string>();
  for (const log of getDb()
    .select()
    .from(activityLog)
    .where(
      and(eq(activityLog.taskId, id), eq(activityLog.action, "update"), eq(activityLog.actor, "human"), gt(activityLog.createdAt, since))
    )
    .all()) {
    try {
      const detail = JSON.parse(log.detail ?? "{}") as Record<string, unknown>;
      for (const f of WORK_FIELDS) if (f in detail) found.add(f);
    } catch {
      // 壊れた記録は飛ばす
    }
  }
  return WORK_FIELDS.filter((f) => found.has(f));
}

export function startedAt(id: string, before?: string | null): string | null {
  let start: string | null = null;
  for (const log of getDb()
    .select()
    .from(activityLog)
    .where(
      and(
        eq(activityLog.taskId, id),
        inArray(activityLog.action, ["claim", "status_change", "release", "unclaim"]),
        // 指定の時刻(完了報告など)までの記録で探す。差し戻しの後に別のセッションが claim して手を引くと、
        // その claim を着手と数え、差し戻し前の作業中の指示が消えた
        before ? lte(activityLog.createdAt, before) : undefined
      )
    )
    .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
    .limit(50)
    .all()) {
    // 自動の戻し(release)・AIが手を引いた記録(unclaim)と、占有が切れるほど間の空いた claim は、前の作業との区切り
    if (log.action === "release" || log.action === "unclaim") {
      if (start) break;
      continue;
    }
    if (log.action === "claim") {
      if (start && Date.parse(start) - Date.parse(log.createdAt) > CLAIM_TTL_MS) break;
      start = log.createdAt;
      continue;
    }
    try {
      const detail = JSON.parse(log.detail ?? "{}");
      if (detail.to === "doing") start = log.createdAt;
      // 質問(判断待ちへ)と回答で戻った移動は、同じ作業の続き。そこでは止めずに前の着手まで遡る
      // (回答の後の補足を読まずに完了しても、知らせが出なかった)
      else if (start && detail.to !== "waiting" && detail.reason !== "answer" && detail.reason !== "withdraw") break;
    } catch {
      // 壊れた記録は飛ばす
    }
  }
  return start;
}

export function completeTask(
  id: string,
  report: unknown,
  actor: Actor,
  /** decisions は報告の「決める事」と選択肢、purpose は何のためのタスクか(#1625。形は lib/reportDecisions.ts で確かめてから渡す) */
  extra: { actualMin?: number; fields?: Partial<TaskInput>; decisions?: Decision[]; purpose?: string; tidy?: Tidy; decided?: string } = {}
): { task: Task; unreadHumanComment?: string; humanChangedFields?: string[] } | null {
  const text = assertText(report, "report", 20_000);
  // 記録する本文(接頭辞つき)で長さを確かめてから書く。完了だけ書いて報告が長さで落ちると、報告の無い完了が残った。
  // 記録の上限は接頭辞の分だけ大きい(上限ちょうどの報告を断らない)
  const body = `✅ 完了報告\n${text.trim()}`;
  assertText(body, "report", RECORD_MAX);
  const db = getDb();
  const existing = db.select().from(tasks).where(eq(tasks.id, id)).get();
  if (!existing) return null;
  if (existing.status === "done" || existing.status === "archived") {
    throw new ValidationError("既に完了済みです。報告の追記は add_comment を使ってください");
  }
  if (isReportPending(existing)) {
    throw new ValidationError("報告済みで、人間が選ぶのを待っています。報告の追記は add_comment を使ってください");
  }
  // 未回答の質問を残したまま報告すると、人間の🔔に答えようのない質問が残る
  if (actor.startsWith("ai:") && countOpenQuestions(id) > 0) {
    throw new ValidationError(
      "未回答の質問があります。回答を待つか、update_task で status=todo に戻して質問を取り下げてから完了してください"
    );
  }
  // 着手の時刻は記録(claim・作業中への移動)から取る。claimedAt は自分の更新のたびに延びるので基準にならない
  const since = startedAt(id) ?? existing.claimedAt ?? existing.updatedAt;
  // 着手より前の指示も見る(前のセッションが手放した・落ちた回や、着手前に今日の回へ書いた指示が、読まれないまま完了した)。
  // 起点は着手より前の、AIの最後の発言(どのセッションでも)。手放し・claim の記録は区切りにしない
  const unreadSince = unreadStart(existing, since);
  let unread: string | undefined;
  // 着手より後に人間が書いた指示(種類なし)のうち、このAIが後で返していない物は、読まずに完了した可能性がある。
  // 回答・定型記録は飛ばして遡る(質問の前に書かれた指示が、回答の陰に隠れていた)
  const recent = db
    .select()
    .from(activityLog)
    .where(and(eq(activityLog.taskId, id), eq(activityLog.action, "comment"), gt(activityLog.createdAt, unreadSince)))
    .orderBy(desc(activityLog.createdAt), desc(activityLog.id))
    .limit(50)
    .all();
  // 手放された前の作業の返事は返事に数えない(受け取りだけ返して手放した指示が、自動承認で閉じた)
  const releasedAt = lastReleaseAt(id, unreadSince, since);
  const pending: string[] = [];
  for (const c of recent) {
    let detail: { text?: string; kind?: string; cross?: unknown } = {};
    try {
      detail = JSON.parse(c.detail ?? "{}");
    } catch {
      continue;
    }
    // 定型記録と、自分の質問の取り下げの記録は返事に数えない(取り下げの後の完了で、質問前の指示が隠れていた)
    if (detail.kind === "note" || detail.kind === "withdraw" || c.actor === SYSTEM_ACTOR || isAsideNote(c.actor, detail)) continue;
    if (fromHuman(c.actor, detail)) {
      if (!detail.kind) pending.unshift(textForAi(detail));
      continue;
    }
    if (c.actor.startsWith("ai:") && releasedAt && c.createdAt < releasedAt) continue;
    if (c.actor === actor) break; // このAIが返した。それより前の指示は読んだ物とする
    // 前のセッションが着手より前に返していれば、それより前は読んだ物とする
    if (c.actor.startsWith("ai:") && c.createdAt < since) break;
  }
  if (pending.length > 0) unread = pending.join("\n");
  // 着手の後に人間が受け入れ条件・説明などを書き換えていたら知らせる(古い条件のまま完了し、差し戻しで1往復増えた)
  const changed = humanChangesSince(id, since);
  // AIの報告では完了にしない(#459)。作業中のまま報告の印を付け、人間が「完了にする」を選んだ時に完了になる。
  // 前提が解けるのも、日課の次の回を作るのも、その時。報告と印は1つのトランザクションで書く
  const task = db.transaction(() => {
    const doing = updateTask(
      id,
      { ...(extra.fields ?? {}), status: "doing", ...(extra.actualMin !== undefined ? { actualMin: extra.actualMin } : {}) },
      actor
    );
    if (!doing) return null;
    addComment(id, body, actor, "report", { decisions: extra.decisions, tidy: extra.tidy, decided: extra.decided });
    if (extra.purpose) db.update(tasks).set({ purpose: extra.purpose }).where(eq(tasks.id, id)).run();
    // 占有は外す(報告したAIは手を離した。残すと24時間後に「止まった作業」として Todo へ戻された)
    db.update(tasks)
      .set({ reportedAt: nowIso(), reportedBy: actor, claimedBy: null, claimedAt: null })
      .where(eq(tasks.id, id))
      .run();
    return doing;
  });
  if (!task) return null;
  const done = getTask(id) ?? task;
  // AIの報告は、どれも人間が「完了にする」「続けて依頼する」「自分で続ける」「取り下げる」から選ぶ(#268・#271・#279)。
  // 選ぶまで人間の番に残るので、必ず知らせる(質問しか届かず、報告に気づけなかった)。相談・調査は答えとして知らせる
  // 秘書の案は、毎時の回を待たずに作り始める(#1625)
  if (actor.startsWith("ai:")) draftsSoon();
  if (actor.startsWith("ai:")) notifyDelivered(done, actor, text, isConsultation(existing) ? { answered: true } : {});
  return {
    task: done,
    ...(unread ? { unreadHumanComment: unread } : {}),
    ...(changed.length ? { humanChangedFields: changed } : {}),
  };
}


/** 使っているプロジェクト名(未完了のタスクで多い順)。追加の画面で選ばせる */
export function topProjects(limit = 12): { project: string; count: number }[] {
  return getDb()
    .select({ project: tasks.project, count: sql<number>`count(*)` })
    .from(tasks)
    .where(and(isNotNull(tasks.project), notInArray(tasks.status, ["done", "archived"])))
    .groupBy(tasks.project)
    .orderBy(desc(sql`count(*)`))
    .limit(limit)
    .all()
    .filter((r): r is { project: string; count: number } => !!r.project && r.project.trim() !== "");
}

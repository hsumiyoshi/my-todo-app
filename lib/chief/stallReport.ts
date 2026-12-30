/**
 * 止まったタスクの朝の報告(#1754)を残し、画面の形にし、人間の答えを当てる。
 *
 * - 1日(東京の日)に1つ。多くて3件。朝5時から作り、7時に、ホームの頭と朝のまとめ(通知は増やさない)に出す
 * - 秘書は何も変えない。変えるのは、人間がボタンを押した時だけ(書いた人は人間)
 * - 同じ物を毎朝聞き続けない: 答えの無いまま3回載せたら3日休み、答えた物は2日あける。「違う」と言われた物は、もう載せない
 */
import { sql } from "drizzle-orm";
import type { Actor } from "../auth";
import { getDb } from "../db";
import { addComment, getTask, revertStatus, updateTask, ValidationError, type Task } from "../tasks";
import { dependentsOf } from "../deps";
import { getAiAliases } from "../aliases";
import { requestPrep } from "../prep";
import { closeInto, reopenFrom } from "../tidy";
import { setToday } from "../todayMark";
import { isTodayOn, todayKey } from "../todayMarkRules";
import { tokyoDay } from "../chat/time";
import { linkedAi } from "./consult";
import { progressOf, stalledTasks, type Stalled } from "./stall";
import {
  isStallPlan,
  STALL_ANSWERED_DAYS,
  STALL_ASKS_MAX,
  stallPlanLine,
  stallRows,
  STALL_REPLY_MAX,
  STALL_REST_DAYS,
  STALL_SHOW_HOUR,
  STALL_SHOWN,
  type StallItemView,
  type StallPlan,
  type StallReportView,
} from "./stallRules";
import { SECRETARY_PEN } from "../pen";

const DAY_MS = 86_400_000;
const CLOSED = ["done", "archived"];
const tokyoHour = (d: Date) => Number(d.toLocaleString("en-US", { timeZone: "Asia/Tokyo", hour: "2-digit", hourCycle: "h23" }));

export interface StallItem {
  id: number;
  reportId: number;
  taskId: string;
  facts: string;
  why: string | null;
  plan: StallPlan | null;
  intoId: string | null;
  step: string | null;
  aiPart: string | null;
  aiId: string | null;
  asked: boolean;
  outcome: "used" | "replied" | "wrong" | null;
  /** 答えた時刻。「元に戻す」の後は、戻した時刻(outcome は null) */
  outcomeAt: string | null;
  reply: string | null;
  done: string | null;
  undo: Record<string, unknown> | null;
  /** 載せた報告の日 */
  day: string;
  createdAt: string;
}

type ItemRow = {
  id: number;
  report_id: number;
  task_id: string;
  facts: string;
  why: string | null;
  plan: string | null;
  into_id: string | null;
  step: string | null;
  ai_part: string | null;
  ai_id: string | null;
  asked: number;
  outcome: string | null;
  outcome_at: string | null;
  reply: string | null;
  done: string | null;
  undo: string | null;
  day: string;
  created_at: string;
};
const toItem = (r: ItemRow): StallItem => ({
  id: r.id,
  reportId: r.report_id,
  taskId: r.task_id,
  facts: r.facts,
  why: r.why,
  plan: isStallPlan(r.plan) ? r.plan : null,
  intoId: r.into_id,
  step: r.step,
  aiPart: r.ai_part,
  aiId: r.ai_id,
  asked: !!r.asked,
  outcome: r.outcome as StallItem["outcome"],
  outcomeAt: r.outcome_at,
  reply: r.reply,
  done: r.done,
  undo: r.undo ? (JSON.parse(r.undo) as Record<string, unknown>) : null,
  day: r.day,
  createdAt: r.created_at,
});
const ITEMS = sql`SELECT i.*, r.day, r.created_at FROM stall_items i JOIN stall_reports r ON r.id = i.report_id`;

const itemOf = (id: number): StallItem | null => {
  const r = getDb().get<ItemRow>(sql`${ITEMS} WHERE i.id = ${id}`);
  return r ? toItem(r) : null;
};

/** そのタスクを前に載せた時の物(新しい順) */
export function pastItems(taskId: string, limit = 5): StallItem[] {
  return getDb().all<ItemRow>(sql`${ITEMS} WHERE i.task_id = ${taskId} ORDER BY i.id DESC LIMIT ${limit}`).map(toItem);
}

/** 今は休ませる物か(答えたばかり・答えの無いまま続けて載せた) */
export function resting(s: Pick<Stalled, "task" | "progress">, now = new Date()): boolean {
  const past = pastItems(s.task.id, STALL_ASKS_MAX);
  const last = past[0];
  if (!last) return false;
  if (last.outcome) return now.getTime() - Date.parse(last.outcomeAt!) < STALL_ANSWERED_DAYS * DAY_MS;
  const unanswered = past.findIndex((p) => p.outcome || p.createdAt < s.progress.at);
  if ((unanswered === -1 ? past.length : unanswered) < STALL_ASKS_MAX) return false;
  return Date.parse(tokyoDay(now)) - Date.parse(last.day) <= STALL_REST_DAYS * DAY_MS;
}

export interface StallQueue {
  /** 人間に聞く候補(聞く順) */
  ask: Stalled[];
  aiOnly: number;
  waiting: number;
}

export function stallQueue(now = new Date(), stalled: Stalled[] = stalledTasks(now)): StallQueue {
  return {
    ask: stalled.filter((s) => s.turn === "human" && !resting(s, now)),
    aiOnly: stalled.filter((s) => s.turn === "ai").length,
    waiting: stalled.filter((s) => s.turn === "waiting").length,
  };
}

/** 報告に載せる1件(秘書の回が作った物か、数えて分かる訳だけの物) */
export interface StallPick {
  s: Stalled;
  why?: string;
  plan?: StallPlan;
  intoId?: string | null;
  step?: string;
  aiPart?: string | null;
  aiId?: string | null;
  asked?: boolean;
}

/** その日の報告があるか */
export const hasReport = (day: string): boolean => !!getDb().get(sql`SELECT 1 AS n FROM stall_reports WHERE day = ${day}`);

/** 報告を残す。その日の報告がもうあれば、残さない(false) */
export function saveReport(q: Pick<StallQueue, "aiOnly" | "waiting">, picks: StallPick[], by: { runId: number | null; note: string | null }, now = new Date()): boolean {
  const db = getDb();
  const day = tokyoDay(now);
  return db.transaction(() => {
    if (hasReport(day)) return false;
    const id = db.get<{ id: number }>(
      sql`INSERT INTO stall_reports (day, run_id, made_by, note, ai_only, waiting, created_at)
        VALUES (${day}, ${by.runId}, ${by.note ? "app" : "ai"}, ${by.note}, ${q.aiOnly}, ${q.waiting}, ${now.toISOString()}) RETURNING id`
    )!.id;
    picks.slice(0, STALL_SHOWN).forEach((p, i) =>
      db.run(sql`INSERT INTO stall_items (report_id, pos, task_id, facts, why, plan, into_id, step, ai_part, ai_id, asked)
        VALUES (${id}, ${i + 1}, ${p.s.task.id}, ${p.s.line}, ${p.why ?? null}, ${p.plan ?? null}, ${p.intoId ?? null}, ${p.step ?? null}, ${p.aiPart ?? null}, ${p.aiId ?? null}, ${p.asked ? 1 : 0})`)
    );
    return true;
  });
}

/** 見立てを作れなかった朝の報告。数えて分かる訳だけを、聞く順に3件出す */
export function savePlainReport(note: string, now = new Date(), q: StallQueue = stallQueue(now)): boolean {
  return saveReport(q, q.ask.map((s) => ({ s })), { runId: null, note }, now);
}

const refOf = (t: Task | null) => (t ? { id: t.id, seq: t.seq, title: t.title } : null);

/** 報告を出した後に、人間か AI がタスクを動かした時の1行。動いていなければ null */
function settled(t: Task, movedAt: string, since: string): string | null {
  if (t.status === "done") return "済みました";
  if (t.status === "archived") return "取り下げました";
  if (t.status === "backlog") return "「いつか」に移しました";
  return movedAt > since ? "この報告の後に、動きがありました" : null;
}

function itemView(it: StallItem, t: Task, movedAt: string): StallItemView {
  // 「元に戻す」の後は、戻した時から数え直す(戻した記録を、動きと見ない)
  const since = it.outcomeAt && it.outcomeAt > it.createdAt ? it.outcomeAt : it.createdAt;
  const gone = it.outcome ? null : settled(t, movedAt, since);
  return {
    id: it.id,
    taskId: t.id,
    seq: t.seq,
    title: t.title,
    facts: it.facts,
    behind: dependentsOf(t.id)
      .filter((d) => !CLOSED.includes(d.status))
      .slice(0, 3)
      .map((d) => ({ id: d.id, seq: d.seq, title: d.title })),
    why: it.why,
    plan: it.plan,
    into: refOf(it.intoId ? getTask(it.intoId) : null),
    step: it.step,
    aiPart: it.aiPart,
    aiName: it.aiId ? (getAiAliases()[it.aiId] ?? null) : null,
    asked: it.asked,
    waits: t.status === "waiting" ? "question" : t.status === "doing" && t.reportedAt ? "report" : null,
    outcome: it.outcome ?? (gone ? "closed" : null),
    done: it.done ?? gone,
    canUndo: !!it.undo,
  };
}

/** 人間の画面に出す、今日の報告。朝7時より前と、報告の無い日は null */
export function stallReport(now = new Date()): StallReportView | null {
  if (tokyoHour(now) < STALL_SHOW_HOUR) return null;
  const db = getDb();
  const r = db.get<{ id: number; day: string; note: string | null; ai_only: number; waiting: number }>(sql`SELECT * FROM stall_reports WHERE day = ${tokyoDay(now)}`);
  if (!r) return null;
  const items = db.all<ItemRow>(sql`${ITEMS} WHERE i.report_id = ${r.id} ORDER BY i.pos`).map(toItem);
  const rows = items.flatMap((it) => {
    const t = getTask(it.taskId);
    return t ? [{ it, t }] : [];
  });
  const progress = progressOf(rows.map((x) => x.t), now);
  return {
    day: r.day,
    items: rows.map(({ it, t }) => itemView(it, t, progress.get(t.id)!.at)),
    aiOnly: r.ai_only,
    waiting: r.waiting,
    note: r.note,
  };
}

/** 朝のまとめ(1日1回の通知)に入れる1行。聞く物が無ければ null */
export function stallDigestLine(now = new Date()): string | null {
  const open = stallReport(now)?.items.filter((it) => !it.outcome) ?? [];
  return open.length ? `🧭 秘書から、きょう聞く事 ${open.length}件: ${open.map((it) => `#${it.seq} ${it.title}`).join(" / ")}` : null;
}

/** 窓の秘書が読む、今日の朝の報告(get_day の終わりに付ける) */
export function stallLines(now = new Date()): string[] {
  const r = stallReport(now);
  if (!r?.items.length) return [];
  const say = (it: StallItemView) =>
    [`#${it.seq} ${it.title}(${it.facts})`, it.why ? `訳: ${it.why}` : "", it.plan ? `案: ${stallPlanLine(it)}` : "", ...stallRows(it).map((r) => `${r.label}: ${r.text}`), it.done ? `今: ${it.done}` : "まだ答えていない"]
      .filter(Boolean)
      .join(" / ");
  return ["秘書の朝の報告(きょう人間に聞いた事):", ...r.items.map(say)];
}

const humanOnly = (actor: Actor) => {
  if (actor !== "human") throw new ValidationError("秘書の報告に答えるのは、人間だけです");
};

function finish(id: number, outcome: "used" | "replied" | "wrong", done: string, now: Date, extra: { reply?: string; undo?: Record<string, unknown> } = {}): void {
  getDb().run(sql`UPDATE stall_items SET outcome = ${outcome}, outcome_at = ${now.toISOString()}, done = ${done}, reply = ${extra.reply ?? null}, undo = ${extra.undo ? JSON.stringify(extra.undo) : null} WHERE id = ${id}`);
}

/**
 * 人間の言葉を、タスクのコメントに書く。人間の担当のタスクでは、頼む AI あての印を付ける(付けないと、どの AI にも届かない)。
 * pen: 案のボタンで書く文は秘書の物なので、書いた人の印を付ける(#1838)
 */
function tell(t: Task, text: string, aiId: string | null, pen?: typeof SECRETARY_PEN): boolean {
  addComment(t.id, text, "human", undefined, { ...(t.assigneeType !== "ai" && aiId ? { to: aiId } : {}), pen });
  return t.assigneeType === "ai" || !!aiId;
}

const nameOf = (aiId: string | null | undefined) => (aiId && getAiAliases()[aiId]) || "AI";

/** 案のボタン。案ごとに、人間として1つだけ動かす。何が起きたかの1行と、元に戻すための値を返す */
function usePlan(it: StallItem, t: Task, now: Date): { done: string; undo?: Record<string, unknown> } {
  const plan = it.plan ?? "go";
  if (plan === "split") {
    const r = requestPrep(t.id, it.aiPart ?? undefined, "human", it.aiId ?? undefined)!;
    return { done: `${nameOf(it.aiId)}に任せました(#${r.child.seq} の新しいタスク)。あなたの分は、このタスクに残っています` };
  }
  if (plan === "nudge") {
    // 人間が書いたのに AI が返していない物(#1775)。担当と予定日は変えず、その AI に返事だけを頼む
    if (t.status === "waiting") throw new ValidationError("AI の質問が届いています。タスクを開いて、質問に答えてください");
    if (!tell(t, ["返事をください。このタスクは、あなたの返事を待って止まっています。", ...(it.aiPart ? [`頼みたい事: ${it.aiPart}`] : [])].join("\n"), it.aiId, SECRETARY_PEN)) throw new ValidationError("返事を頼む AI が見つかりません。タスクを開いて、担当を選んでください");
    return { done: `${nameOf(it.aiId)}に、返事を頼みました` };
  }
  if (plan === "merge") {
    const into = it.intoId ? getTask(it.intoId) : null;
    if (!into || CLOSED.includes(into.status)) throw new ValidationError("合流する先のタスクが、もう済んでいます。タスクを開いて決めてください");
    addComment(into.id, `#${t.seq}「${t.title}」を、ここにまとめました。${it.step ? `残り: ${it.step}` : ""}`.trim(), "human", undefined, { pen: SECRETARY_PEN });
    closeInto(into, [t.id], "human");
    return { done: `#${into.seq} にまとめました`, undo: { into: into.id } };
  }
  if (plan === "rest") {
    // 予定日が残っていると、過ぎた予定日で、すぐ Todo に戻る(promoteScheduled)
    updateTask(t.id, { status: "backlog", scheduledDate: "" }, "human");
    return { done: "「いつか」に移しました", undo: { status: t.status, scheduledDate: t.scheduledDate } };
  }
  if (plan === "drop") {
    updateTask(t.id, { status: "archived" }, "human");
    return { done: "取り下げました", undo: { archived: true } };
  }
  const done: string[] = [];
  if (!isTodayOn(t, todayKey(now))) {
    setToday(t.id, true, "human", now);
    done.push("「今日やる」に入れました");
  }
  // AI の質問を待つタスクのコメントは、答えるまで AI に届かないので書かない
  if (it.aiPart && t.status !== "waiting") {
    const text = ["秘書の案で進めます。", ...(it.step ? [`最初の一歩: ${it.step}`] : []), `AI がする事: ${it.aiPart}`].join("\n");
    if (tell(t, text, it.aiId)) done.push(`${nameOf(it.aiId)}に頼みました`);
  }
  return { done: done.join("。") || "きょう始めます" };
}

function takeBack(it: StallItem): void {
  const u = it.undo ?? {};
  if (it.outcome === "wrong") return;
  const t = getTask(it.taskId);
  if (!t) throw new ValidationError("タスクが見つかりません");
  if (typeof u.into === "string") {
    if (!reopenFrom(u.into, [t.id], "human").length) throw new ValidationError("その後にタスクが動いたので、元に戻せません。タスクを開いて直してください");
  } else if (u.archived) {
    if (t.status !== "archived") throw new ValidationError("その後にタスクが動いたので、元に戻せません。タスクを開いて直してください");
    revertStatus(t.id, "human", "archived");
  } else {
    if (t.status !== "backlog") throw new ValidationError("その後にタスクが動いたので、元に戻せません。タスクを開いて直してください");
    updateTask(t.id, { status: u.status as Task["status"], scheduledDate: (u.scheduledDate as string | null) ?? "" }, "human");
  }
}

/**
 * 報告の1件への、人間の答え。
 * use = 案のボタン / reply = 書いて返す(タスクのコメントになり、担当の AI にも届く)/ wrong = もう聞かない / undo = 元に戻す
 */
export function answerStall(id: unknown, act: unknown, text: unknown, actor: Actor, now = new Date()): void {
  humanOnly(actor);
  const it = typeof id === "number" ? itemOf(id) : null;
  if (!it) throw new ValidationError("報告のその1件が見つかりません。画面を読み直してください");
  const db = getDb();
  db.transaction(() => {
    if (act === "undo") {
      if (!it.undo) throw new ValidationError("元に戻せる物がありません");
      takeBack(it);
      db.run(sql`UPDATE stall_items SET outcome = NULL, done = NULL, reply = NULL, undo = NULL,
        outcome_at = (SELECT MAX(created_at) FROM activity_log WHERE task_id = ${it.taskId}) WHERE id = ${it.id}`);
      return;
    }
    if (it.outcome) throw new ValidationError("その1件には、もう答えています。画面を読み直してください");
    const t = getTask(it.taskId);
    if (!t || CLOSED.includes(t.status)) throw new ValidationError("そのタスクは、もう済んでいます。画面を読み直してください");
    if (act === "use") {
      const r = usePlan(it, t, now);
      finish(it.id, "used", r.done, now, { undo: r.undo });
      return;
    }
    if (act === "reply") {
      const body = typeof text === "string" ? text.trim() : "";
      if (!body) throw new ValidationError("返す言葉を書いてください");
      if (body.length > STALL_REPLY_MAX) throw new ValidationError(`返す言葉は${STALL_REPLY_MAX}字までです`);
      const ai = it.aiId ?? linkedAi(t);
      const sent = tell(t, body, ai);
      finish(it.id, "replied", sent ? `タスクに書き、${nameOf(t.assigneeType === "ai" ? t.assigneeId : ai)}に届けました` : "タスクに書きました", now, { reply: body });
      return;
    }
    if (act === "wrong") {
      finish(it.id, "wrong", "この物は、もう聞きません", now, { undo: {} });
      return;
    }
    throw new ValidationError("act は use・reply・wrong・undo のどれかです");
  });
}

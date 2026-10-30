import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { createTask, getTask, updateTask, ValidationError, type Task } from "../tasks";
import { normalize } from "../similarTasks";
import { ACTIONS, KINDS, LIMITS, MAX_LEN, type Suggestion, type SuggestionKind, type SuggestionState } from "./model";

export * from "./model";

/**
 * AIのおすすめ(#401): AIが今あるタスクのリマインドと、まだ無いことの提案を出し、人間が1件ずつ答える。
 * 新しい組が来たら、答えていない前の組は下げる(画面に出るのはいつも最新の組だけ)
 */

/** 人間が「要らない」と答えた物を、また出さない日数 */
export const DISMISS_DAYS = { remind: 14, new: 60 } as const;

const OPEN_TASK = ["inbox", "backlog", "todo", "doing"];

interface Row {
  id: number;
  batch: string;
  kind: SuggestionKind;
  task_id: string | null;
  title: string;
  reason: string;
  step: string | null;
  state: SuggestionState;
  created_task_id: string | null;
  created_by: string;
  created_at: string;
  answered_at: string | null;
  notified_at: string | null;
}

function toSuggestion(r: Row): Suggestion {
  const t = r.task_id ? getTask(r.task_id) : null;
  return {
    id: r.id,
    batch: r.batch,
    kind: r.kind,
    taskId: r.task_id,
    task: t ? { seq: t.seq, status: t.status, dueDate: t.dueDate, scheduledDate: t.scheduledDate } : null,
    title: r.title,
    reason: r.reason,
    step: r.step,
    state: r.state,
    createdTaskId: r.created_task_id,
    createdBy: r.created_by,
    createdAt: r.created_at,
    answeredAt: r.answered_at,
    notifiedAt: r.notified_at,
  };
}

function text(v: unknown, name: string, max: number, required: boolean): string | null {
  if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) {
    if (required) throw new ValidationError(`${name}を書いてください`);
    return null;
  }
  if (typeof v !== "string") throw new ValidationError(`${name}は文字で送ってください`);
  const t = v.trim();
  if (t.length > max) throw new ValidationError(`${name}は${max}字までです`);
  return t;
}

const daysAgo = (now: Date, days: number) => new Date(now.getTime() - days * 86400_000).toISOString();

interface Clean {
  kind: SuggestionKind;
  taskId: string | null;
  title: string;
  reason: string;
  step: string | null;
}

/**
 * おすすめの組を出す(AIだけ)。リマインドは3件・提案は2件まで。
 * 答えていない前の組は下げる。要らないと言われた物は、しばらく出せない
 */
export function addSuggestions(raw: unknown, actor: string, today: string, now = new Date()): Suggestion[] {
  if (!actor.startsWith("ai:")) throw new ValidationError("おすすめを出せるのはAIだけです");
  if (!Array.isArray(raw) || raw.length === 0) throw new ValidationError("items はおすすめの配列で送ってください(1件以上)");
  const db = getDb();
  const dismissed = db.all<{ kind: SuggestionKind; task_id: string | null; title: string; answered_at: string }>(
    sql`SELECT kind, task_id, title, answered_at FROM suggestions WHERE state = 'dismissed' AND answered_at >= ${daysAgo(now, DISMISS_DAYS.new)}`
  );
  const openTitles = new Set(
    db
      .all<{ title: string }>(sql`SELECT title FROM tasks WHERE status IN ('inbox', 'backlog', 'todo', 'doing', 'waiting')`)
      .map((r) => normalize(r.title))
  );
  const items: Clean[] = raw.map((x, i) => {
    if (!x || typeof x !== "object") throw new ValidationError(`${i + 1}件目が読めません`);
    const r = x as Record<string, unknown>;
    if (!(KINDS as readonly unknown[]).includes(r.kind)) throw new ValidationError(`${i + 1}件目の kind は remind か new です`);
    const kind = r.kind as SuggestionKind;
    const reason = text(r.reason, `${i + 1}件目の理由`, MAX_LEN.reason, true)!;
    const step = text(r.step, `${i + 1}件目の次の一歩`, MAX_LEN.step, false);
    if (kind === "remind") {
      if (typeof r.task_id !== "string" || !r.task_id) throw new ValidationError(`${i + 1}件目: リマインドは task_id(今あるタスク)を送ってください`);
      const t: Task | null = getTask(r.task_id);
      if (!t) throw new ValidationError(`${i + 1}件目: タスクが見つかりません: ${r.task_id}`);
      if (!OPEN_TASK.includes(t.status)) throw new ValidationError(`${i + 1}件目: #${t.seq} は終わっているか判断待ちなので、リマインドできません`);
      if (t.assigneeType === "ai") throw new ValidationError(`${i + 1}件目: #${t.seq} はAI担当です。リマインドは人間のタスクだけです`);
      const cut = daysAgo(now, DISMISS_DAYS.remind);
      if (dismissed.some((d) => d.kind === "remind" && d.task_id === t.id && d.answered_at >= cut))
        throw new ValidationError(`${i + 1}件目: #${t.seq} は${DISMISS_DAYS.remind}日以内に「要らない」と答えた物です`);
      return { kind, taskId: t.id, title: t.title, reason, step };
    }
    const title = text(r.title, `${i + 1}件目の題名`, MAX_LEN.title, true)!;
    const key = normalize(title);
    if (openTitles.has(key)) throw new ValidationError(`${i + 1}件目: 「${title}」は今あるタスクと同じです。リマインド(kind=remind)で出してください`);
    if (dismissed.some((d) => d.kind === "new" && normalize(d.title) === key))
      throw new ValidationError(`${i + 1}件目: 「${title}」は${DISMISS_DAYS.new}日以内に「要らない」と答えた物です`);
    return { kind, taskId: null, title, reason, step };
  });
  for (const kind of KINDS) {
    const n = items.filter((i) => i.kind === kind).length;
    if (n > LIMITS[kind]) throw new ValidationError(`${kind === "remind" ? "リマインド" : "提案"}は1回に${LIMITS[kind]}件までです`);
  }
  const keys = items.map((i) => (i.kind === "remind" ? `t:${i.taskId}` : `n:${normalize(i.title)}`));
  if (new Set(keys).size !== keys.length) throw new ValidationError("同じおすすめが2回入っています");

  const at = now.toISOString();
  const ids = db.transaction((tx) => {
    tx.run(sql`UPDATE suggestions SET state = 'expired' WHERE state = 'open'`);
    return items.map((i) => {
      tx.run(sql`INSERT INTO suggestions (batch, kind, task_id, title, reason, step, state, created_by, created_at)
        VALUES (${today}, ${i.kind}, ${i.taskId}, ${i.title}, ${i.reason}, ${i.step}, 'open', ${actor}, ${at})`);
      return tx.get<{ id: number }>(sql`SELECT last_insert_rowid() AS id`)!.id;
    });
  });
  return ids.map((id) => getSuggestion(id)!);
}

export function getSuggestion(id: number): Suggestion | null {
  const r = getDb().get<Row>(sql`SELECT * FROM suggestions WHERE id = ${id}`);
  return r ? toSuggestion(r) : null;
}

/**
 * 答え待ちのおすすめ(最新の組)。リマインドを先に出す。
 * 出した後に対象のタスクが終わった・AI担当になった物は、答えを待たずに下げる
 */
export function listOpenSuggestions(): Suggestion[] {
  const db = getDb();
  const rows = db.all<Row>(sql`SELECT * FROM suggestions WHERE state = 'open' ORDER BY CASE kind WHEN 'remind' THEN 0 ELSE 1 END, id`);
  const out: Suggestion[] = [];
  for (const r of rows) {
    const s = toSuggestion(r);
    const t = r.task_id ? getTask(r.task_id) : null;
    if (r.kind === "remind" && (!t || !OPEN_TASK.includes(t.status) || t.assigneeType === "ai")) {
      db.run(sql`UPDATE suggestions SET state = 'expired' WHERE id = ${r.id}`);
      continue;
    }
    out.push(s);
  }
  return out;
}

/** 直近の答え(AIが次のおすすめを選ぶ時に読む) */
export function recentSuggestions(days = 30, now = new Date()): Suggestion[] {
  return getDb()
    .all<Row>(sql`SELECT * FROM suggestions WHERE created_at >= ${daysAgo(now, days)} ORDER BY id DESC LIMIT 60`)
    .map(toSuggestion);
}

const ACTION_STATE: Record<string, SuggestionState> = { today: "today", later: "later", dismiss: "dismissed", task: "tasked" };

/**
 * 人間が1件に答える。
 * - today: 対象のタスクを今日やる物にする(Inbox・Backlog は Todo に上げる)
 * - task: 提案をタスク(Todo)にする。理由と次の一歩を説明に残す
 */
export function answerSuggestion(id: number, action: unknown, today: string, now = new Date()): { suggestion: Suggestion; task: Task | null } {
  const s = getSuggestion(id);
  if (!s) throw new ValidationError("おすすめが見つかりません");
  if (s.state !== "open") throw new ValidationError("このおすすめには、もう答えています");
  if (typeof action !== "string" || !ACTIONS[s.kind].includes(action))
    throw new ValidationError(`答えは ${ACTIONS[s.kind].join(" / ")} のどれかです`);
  const db = getDb();
  let task: Task | null = null;
  db.transaction(() => {
    if (action === "today") {
      const t = s.taskId ? getTask(s.taskId) : null;
      if (!t || !OPEN_TASK.includes(t.status)) throw new ValidationError("対象のタスクは、もう終わっています");
      task = updateTask(t.id, { scheduledDate: today, ...(t.status === "inbox" || t.status === "backlog" ? { status: "todo" } : {}) }, "human");
    } else if (action === "task") {
      const lines = ["AIのおすすめから(#401)", `理由: ${s.reason}`, ...(s.step ? [`次の一歩: ${s.step}`] : [])];
      task = createTask({ title: s.title, status: "todo", assigneeType: "human", description: lines.join("\n") }, "human");
    }
    db.run(sql`UPDATE suggestions SET state = ${ACTION_STATE[action]}, answered_at = ${now.toISOString()}, created_task_id = ${task && action === "task" ? (task as Task).id : null} WHERE id = ${id}`);
  });
  return { suggestion: getSuggestion(id)!, task };
}

/** 通知を送った印(同じ組を2回知らせない) */
export function markNotified(ids: number[], now = new Date()) {
  const db = getDb();
  for (const id of ids) db.run(sql`UPDATE suggestions SET notified_at = ${now.toISOString()} WHERE id = ${id}`);
}

import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { createTask, type Task } from "../tasks";
import {
  addDay,
  categoryOrder,
  cleanDay,
  cleanItemInput,
  type ItemView,
  ItemInputError,
  type LifeItem,
  type LinkedTask,
  LIMITS,
  type PlanStep,
  RELATIONS,
  viewOf,
} from "./model";

export * from "./model";

/**
 * もの・こと・人(#893): 暮らしの項目を持ち、項目から計画を立ててタスクを起こす。
 * 結び付いたタスクと、タスクにしないでやった事(やったの記録)から、最後に関わった日と次の日付を数える。
 * 人間は画面で全部を見て直す。AI は MCP の item_* で読み書きする(どの AI も読める。人間が決めた)
 */

type Row = {
  id: number;
  name: string;
  category: string | null;
  kind: string | null;
  what: string | null;
  want: string | null;
  measure: string | null;
  now: string | null;
  interval_days: number | null;
  relation: string | null;
  next_move: string | null;
  refs: string;
  dates: string;
  fields: string;
  plan: string;
  state: string;
  rest_until: string | null;
  skip_date: string | null;
  created_at: string;
  created_by: string;
  updated_at: string;
  updated_by: string;
};

const json = <T>(v: string, fallback: T): T => {
  try {
    const x = JSON.parse(v);
    return Array.isArray(x) ? (x as T) : fallback;
  } catch {
    return fallback;
  }
};

const toItem = (r: Row): LifeItem => ({
  id: r.id,
  name: r.name,
  category: r.category,
  kind: r.kind,
  what: r.what,
  want: r.want,
  measure: r.measure,
  now: r.now,
  intervalDays: r.interval_days,
  // 知らない値は、決めていない物として読む(画面とAIに、読めない印を出さない)
  relation: r.relation && Object.hasOwn(RELATIONS, r.relation) ? (r.relation as LifeItem["relation"]) : null,
  nextMove: r.next_move,
  refs: json(r.refs, []),
  dates: json(r.dates, []),
  fields: json(r.fields, []),
  plan: json(r.plan, []),
  state: (r.state as LifeItem["state"]) ?? "active",
  restUntil: r.rest_until,
  skipDate: r.skip_date,
  createdAt: r.created_at,
  createdBy: r.created_by,
  updatedAt: r.updated_at,
  updatedBy: r.updated_by,
});

/** その土地の日付(サーバーは日本時間で動く) */
const dayOf = (iso: string) => new Date(iso).toLocaleDateString("sv-SE");

type LinkRow = {
  item_id: number;
  id: string;
  seq: number | null;
  title: string;
  status: string;
  due_date: string | null;
  scheduled_date: string | null;
  created_at: string;
  completed_at: string | null;
};
const toLinked = (r: LinkRow): LinkedTask => ({
  id: r.id,
  seq: r.seq,
  title: r.title,
  status: r.status,
  dueDate: r.due_date,
  scheduledDate: r.scheduled_date,
  createdOn: dayOf(r.created_at),
  completedOn: r.completed_at ? dayOf(r.completed_at) : null,
});

/** 結び付いたタスク(消したタスクは出さない)。itemId を渡すと、その項目の分だけ */
function linkedTasks(itemId?: number): Map<number, LinkedTask[]> {
  const rows = getDb().all<LinkRow>(sql`SELECT l.item_id, t.id, t.seq, t.title, t.created_at,
      -- 完了した後のやり取りの途中(#1816)は、済んだ物のまま出す
      CASE WHEN t.talk IS NULL THEN t.status ELSE 'done' END AS status,
      coalesce(t.due_date, json_extract(t.talk, '$.put.dueDate')) AS due_date,
      coalesce(t.scheduled_date, json_extract(t.talk, '$.put.scheduledDate')) AS scheduled_date,
      coalesce(t.completed_at, json_extract(t.talk, '$.completedAt')) AS completed_at
    FROM item_links l JOIN tasks t ON t.id = l.task_id
    WHERE (${itemId ?? null} IS NULL OR l.item_id = ${itemId ?? null})
    ORDER BY t.created_at DESC`);
  const out = new Map<number, LinkedTask[]>();
  for (const r of rows) out.set(r.item_id, [...(out.get(r.item_id) ?? []), toLinked(r)]);
  return out;
}

function markDays(itemId?: number): Map<number, string[]> {
  const rows = getDb().all<{ item_id: number; on_date: string }>(
    sql`SELECT item_id, on_date FROM item_marks WHERE (${itemId ?? null} IS NULL OR item_id = ${itemId ?? null})`
  );
  const out = new Map<number, string[]>();
  for (const r of rows) out.set(r.item_id, [...(out.get(r.item_id) ?? []), r.on_date]);
  return out;
}

export function getItem(id: number): LifeItem | null {
  const r = getDb().get<Row>(sql`SELECT * FROM life_items WHERE id = ${id}`);
  return r ? toItem(r) : null;
}

const mustItem = (id: number): LifeItem => {
  const it = getItem(id);
  if (!it) throw new ItemInputError(`項目 ${id} が見つかりません`);
  return it;
};

/** 一覧。分類の順(決まった分類が先)、分類の中は名前の順。外した物は includeDropped の時だけ */
export function listItems(today: string, f: { includeDropped?: boolean; category?: string } = {}): ItemView[] {
  const rows = getDb().all<Row>(sql`SELECT * FROM life_items ORDER BY name`);
  const tasks = linkedTasks();
  const marks = markDays();
  return rows
    .map(toItem)
    .filter((it) => (f.includeDropped || it.state !== "dropped") && (!f.category || it.category === f.category))
    .map((it) => viewOf(it, tasks.get(it.id) ?? [], marks.get(it.id) ?? [], today))
    .sort((a, b) => categoryOrder(a.category, b.category) || a.name.localeCompare(b.name, "ja"));
}

export interface ItemMark {
  id: number;
  onDate: string;
  note: string | null;
  createdBy: string;
}

/** 1件と、結び付いたタスク・やったの記録(新しい順に30件) */
export function itemDetail(id: number, today: string): { item: ItemView; tasks: LinkedTask[]; marks: ItemMark[] } | null {
  const it = getItem(id);
  if (!it) return null;
  const tasks = linkedTasks(id).get(id) ?? [];
  const marks = getDb()
    .all<{ id: number; on_date: string; note: string | null; created_by: string }>(
      sql`SELECT id, on_date, note, created_by FROM item_marks WHERE item_id = ${id} ORDER BY on_date DESC, id DESC LIMIT 30`
    )
    .map((m) => ({ id: m.id, onDate: m.on_date, note: m.note, createdBy: m.created_by }));
  return { item: viewOf(it, tasks, markDays(id).get(id) ?? [], today), tasks, marks };
}

const save = (id: number, it: Omit<LifeItem, "id" | "createdAt" | "createdBy" | "updatedAt" | "updatedBy">, actor: string, now: Date) =>
  getDb().run(sql`UPDATE life_items SET name = ${it.name}, category = ${it.category}, kind = ${it.kind}, what = ${it.what}, want = ${it.want},
    measure = ${it.measure}, now = ${it.now}, interval_days = ${it.intervalDays}, relation = ${it.relation}, next_move = ${it.nextMove},
    refs = ${JSON.stringify(it.refs)}, dates = ${JSON.stringify(it.dates)}, fields = ${JSON.stringify(it.fields)}, plan = ${JSON.stringify(it.plan)},
    state = ${it.state}, rest_until = ${it.restUntil}, skip_date = ${it.skipDate},
    updated_at = ${now.toISOString()}, updated_by = ${actor} WHERE id = ${id}`);

/** 段取りのタスクは、台帳に有る物だけを残す(消したタスクや、作った覚えの無い id を持たない) */
function keepKnownTasks(plan: PlanStep[]): PlanStep[] {
  return plan.map((s) => (s.taskId && !getDb().get(sql`SELECT 1 AS x FROM tasks WHERE id = ${s.taskId}`) ? { ...s, taskId: null } : s));
}

export function addItem(raw: unknown, actor: string, now = new Date()): LifeItem {
  const input = cleanItemInput(raw, true);
  const at = now.toISOString();
  const db = getDb();
  db.run(sql`INSERT INTO life_items (name, created_at, created_by, updated_at, updated_by) VALUES (${input.name!}, ${at}, ${actor}, ${at}, ${actor})`);
  const id = db.get<{ id: number }>(sql`SELECT last_insert_rowid() AS id`)!.id;
  return updateItem(id, { ...(raw as Record<string, unknown>), name: input.name }, actor, now);
}

/** 直す(送った欄だけ)。日付・型ごとの行・段取り・資料は、送った並びに置き換える */
export function updateItem(id: number, raw: unknown, actor: string, now = new Date()): LifeItem {
  const cur = mustItem(id);
  const input = cleanItemInput(raw, false);
  const next = { ...cur };
  for (const [k, v] of Object.entries(input)) if (v !== undefined) (next as Record<string, unknown>)[k] = v;
  if (input.plan) next.plan = keepKnownTasks(input.plan);
  // 見ている物に戻したら、寝かせる期限は外す
  if (input.state === "active" && input.restUntil === undefined) next.restUntil = null;
  save(id, next, actor, now);
  return getItem(id)!;
}

/** 消す(人間だけ)。結び付きとやったの記録も消す。タスクは消さない */
export function deleteItem(id: number): boolean {
  const db = getDb();
  db.run(sql`DELETE FROM item_links WHERE item_id = ${id}`);
  db.run(sql`DELETE FROM item_marks WHERE item_id = ${id}`);
  return db.run(sql`DELETE FROM life_items WHERE id = ${id}`).changes > 0;
}

/** タスクの番号(880・"#880")か id を、台帳のタスクの id にする */
export function taskIdOf(ref: unknown): string {
  const db = getDb();
  let found: { id: string } | undefined;
  if (typeof ref === "number" && Number.isInteger(ref)) found = db.get(sql`SELECT id FROM tasks WHERE seq = ${ref}`);
  else if (typeof ref === "string") {
    const m = /^#?(\d{1,9})$/.exec(ref.trim());
    found = m ? db.get(sql`SELECT id FROM tasks WHERE seq = ${Number(m[1])}`) : db.get(sql`SELECT id FROM tasks WHERE id = ${ref.trim()}`);
  }
  if (!found) throw new ItemInputError(`タスク ${typeof ref === "number" ? `#${ref}` : String(ref)} が見つかりません`);
  return found.id;
}

/** タスクを項目に結び付ける(1つのタスクは1つの項目)。itemId を null にすると外す */
export function linkTask(taskRef: unknown, itemId: number | null, actor: string, now = new Date()): { taskId: string; itemId: number | null } {
  const taskId = taskIdOf(taskRef);
  const db = getDb();
  if (itemId === null) {
    db.run(sql`DELETE FROM item_links WHERE task_id = ${taskId}`);
    return { taskId, itemId: null };
  }
  mustItem(itemId);
  db.run(sql`INSERT INTO item_links (task_id, item_id, linked_at, linked_by) VALUES (${taskId}, ${itemId}, ${now.toISOString()}, ${actor})
    ON CONFLICT(task_id) DO UPDATE SET item_id = excluded.item_id, linked_at = excluded.linked_at, linked_by = excluded.linked_by`);
  return { taskId, itemId };
}

/** そのタスクが結び付いた項目(無ければ null) */
export function itemOfTask(taskId: string): { id: number; name: string } | null {
  return getDb().get<{ id: number; name: string }>(sql`SELECT i.id, i.name FROM item_links l JOIN life_items i ON i.id = l.item_id WHERE l.task_id = ${taskId}`) ?? null;
}

/** タスクにしないでやった事を、日付だけ残す(掃除・電話など) */
export function addMark(itemId: number, raw: { date?: unknown; note?: unknown }, actor: string, today: string, now = new Date()): ItemMark {
  mustItem(itemId);
  const onDate = cleanDay(raw.date, "やった日") ?? today;
  if (onDate > today) throw new ItemInputError("やった日に、先の日付は書けません");
  let note: string | null = null;
  if (raw.note !== undefined && raw.note !== null && raw.note !== "") {
    if (typeof raw.note !== "string") throw new ItemInputError("ひとことは文字で送ってください");
    note = raw.note.trim().slice(0, LIMITS.note) || null;
  }
  const db = getDb();
  db.run(sql`INSERT INTO item_marks (item_id, on_date, note, created_at, created_by) VALUES (${itemId}, ${onDate}, ${note}, ${now.toISOString()}, ${actor})`);
  const id = db.get<{ id: number }>(sql`SELECT last_insert_rowid() AS id`)!.id;
  return { id, onDate, note, createdBy: actor };
}

export function deleteMark(itemId: number, markId: number): boolean {
  return getDb().run(sql`DELETE FROM item_marks WHERE id = ${markId} AND item_id = ${itemId}`).changes > 0;
}

/** 項目から起こすタスクの持ち場。趣味は hobby、ほかは private(仕事=company は対象外) */
const projectOf = (it: LifeItem) => (it.category === "趣味" ? "hobby" : "private");

/** 項目に結び付いたタスクを起こす(人間の担当・Todo) */
function startTask(it: LifeItem, title: string, extra: { dueDate?: string }, actor: string, now: Date): Task {
  const task = createTask({ title: title.slice(0, 200), status: "todo", project: projectOf(it), ...extra }, actor as never);
  linkTask(task.id, it.id, actor, now);
  return task;
}

/** 段取りの1つから、タスクを起こす。もう起こしてあれば、そのタスクを返す */
export function startStepTask(itemId: number, index: number, actor: string, now = new Date()): { task: Task | null; taskId: string; existing: boolean } {
  const it = mustItem(itemId);
  const step = it.plan[index];
  if (!step) throw new ItemInputError(`段取り ${index + 1} が見つかりません`);
  if (step.taskId && getDb().get(sql`SELECT 1 AS x FROM tasks WHERE id = ${step.taskId}`)) return { task: null, taskId: step.taskId, existing: true };
  const task = startTask(it, step.text, {}, actor, now);
  const plan = it.plan.map((s, i) => (i === index ? { ...s, taskId: task.id } : s));
  save(itemId, { ...it, plan }, actor, now);
  return { task, taskId: task.id, existing: false };
}

/**
 * 週の見直しの選択(画面で人間が選ぶ)。
 * - 間が空いた物: move 動かす(次の一手か名前でタスクを起こす) / rest 寝かせる(間の日数だけ) / drop 外す
 * - 日付が近い物: prepare 準備する(その日を締切にしてタスクを起こす) / skip 今回は何もしない
 * - restore: 外した・寝かせた物を、見ている物に戻す
 */
export const REVIEW_ACTIONS = ["move", "rest", "drop", "restore", "prepare", "skip"] as const;
export type ReviewAction = (typeof REVIEW_ACTIONS)[number];

export function reviewItem(itemId: number, action: unknown, actor: string, today: string, now = new Date()): { item: ItemView; task: Task | null } {
  if (typeof action !== "string" || !(REVIEW_ACTIONS as readonly string[]).includes(action)) throw new ItemInputError(`選び方が読めません(${REVIEW_ACTIONS.join(" / ")})`);
  const it = mustItem(itemId);
  let task: Task | null = null;
  const view = () => itemDetail(itemId, today)!.item;
  if (action === "move") task = startTask(it, it.nextMove ?? `${it.name}に関わる`, {}, actor, now);
  else if (action === "rest") save(itemId, { ...it, state: "resting", restUntil: addDay(today, it.intervalDays ?? 30) }, actor, now);
  else if (action === "drop") save(itemId, { ...it, state: "dropped", restUntil: null }, actor, now);
  else if (action === "restore") save(itemId, { ...it, state: "active", restUntil: null }, actor, now);
  else {
    const next = view().next;
    if (!next || next.taskId) throw new ItemInputError("準備する・今回は何もしないは、項目の日付(記念日・決まった日など)が近い時に選べます");
    if (action === "prepare") task = startTask(it, `${it.name}: ${next.label}の準備`, { dueDate: next.date }, actor, now);
    else save(itemId, { ...it, skipDate: next.date }, actor, now);
  }
  return { item: view(), task };
}

/** 寝かせる期限が過ぎた物を、見ている物に戻す(一覧を読む時に呼ぶ) */
export function wakeRested(today: string): number {
  return getDb().run(sql`UPDATE life_items SET state = 'active', rest_until = NULL WHERE state = 'resting' AND rest_until IS NOT NULL AND rest_until < ${today}`).changes;
}

/** タスクの画面で選ぶための、名前と分類だけの一覧(外した物は除く) */
export function itemChoices(): { id: number; name: string; category: string | null }[] {
  return getDb()
    .all<{ id: number; name: string; category: string | null }>(sql`SELECT id, name, category FROM life_items WHERE state != 'dropped' ORDER BY name`)
    .sort((a, b) => categoryOrder(a.category, b.category) || a.name.localeCompare(b.name, "ja"));
}

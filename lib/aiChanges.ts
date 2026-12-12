import fs from "node:fs";
import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { aiFamilyRoot, getAiAliases } from "./aliases";
import { aiDisplayName } from "./aiName";
import { AI_CHANGE_FIELDS, describeAiChange, type AiChangeKind } from "./aiChangeText";
import { getVoiceDb, voiceDbPath } from "./voice/db";
import { ValidationError } from "./tasks";
import { secretaryName } from "./chat/settings";

export { recordAiChange } from "./aiChangeLog";

/**
 * AI が変えた物(#1227)を読み返す側。人間が選んだ形は「どの AI が足した・変えた・消した物も一覧で見る。
 * 人間が書いた AI への一言は、その AI が次に読む」。
 *
 * - 一覧: 記録(ai_changes)と、記録を始める前の30日の履歴(activity_log・day_notes。変える前の値は無い)を合わせる
 * - 見た印と一言は ai_change_reviews に、項目の key ごとに持つ(c:記録の番号 / a:履歴の番号 / n:注記の番号)
 * - 一言は、その AI の覚え書き(lessons)になる。作業用の子(親-札)の物は、受付の親に寄せる(lib/aliases.ts の aiFamilyRoot)
 * - 聞き取り(#398)から足した物は、元の会話を読む時に探す(聞き取りの voice.db は読むだけ)
 */

export const AI_CHANGE_NOTE_MAX = 300;
/** 一覧に出す数の上限 */
export const AI_CHANGE_LIST_MAX = 200;
/** 覚え書きとして AI に返す数 */
export const AI_LESSONS_MAX = 20;
/** 記録を始める前の分を、履歴から読む日数 */
export const AI_CHANGE_BACKFILL_DAYS = 30;

export interface AiChangeSource {
  conversationId: number;
  /** 会話の日(YYYY-MM-DD) */
  date: string;
  title: string;
}

export interface AiChangeItem {
  key: string;
  kind: AiChangeKind;
  at: string;
  actor: string;
  actorLabel: string;
  taskId?: string;
  seq?: number | null;
  title: string;
  noteId?: number;
  date?: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  source?: AiChangeSource;
  seenAt: string | null;
  note: string | null;
  /** ふつうの日本語の1文(画面に出す・覚え書きの what) */
  text: string;
  /** 記録を始める前の履歴から読んだ変更で、変える前の値が無い */
  beforeUnknown?: true;
  /** タスク・注記が、もう無い */
  gone?: true;
}

interface ChangeRow {
  id: number;
  at: string;
  actor: string;
  kind: AiChangeKind;
  task_id: string | null;
  seq: number | null;
  title: string | null;
  note_id: number | null;
  date: string | null;
  before: string | null;
  after: string | null;
}

interface ActRow {
  id: number;
  task_id: string;
  actor: string;
  action: "create" | "update" | "status_change";
  detail: string | null;
  created_at: string;
  seq: number | null;
  title: string;
}

interface NoteRow {
  id: number;
  date: string;
  label: string;
  end_date: string | null;
  yearly: number;
  created_at: string;
  created_by: string;
}

interface ReviewRow {
  key: string;
  seen_at: string | null;
  note: string | null;
}

const parse = (raw: string | null): Record<string, unknown> | null => {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

/** 記録を始めた時刻(lib/db.ts が最初の起動で書く) */
function recordingSince(): string {
  return getDb().get<{ value: string } | undefined>(sql`SELECT value FROM meta WHERE key = 'ai_changes_since'`)?.value ?? new Date(0).toISOString();
}

type Base = Omit<AiChangeItem, "actorLabel" | "seenAt" | "note" | "text">;

function fromChange(r: ChangeRow): Base {
  return {
    key: `c:${r.id}`,
    kind: r.kind,
    at: r.at,
    actor: r.actor,
    ...(r.task_id ? { taskId: r.task_id, seq: r.seq } : {}),
    title: r.title ?? "",
    ...(r.note_id != null ? { noteId: r.note_id } : {}),
    ...(r.date ? { date: r.date } : {}),
    before: parse(r.before),
    after: parse(r.after),
  };
}

/** タグは履歴では JSON の文字なので、配列にする */
function trackedOf(detail: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of AI_CHANGE_FIELDS) {
    if (!(k in detail)) continue;
    let v = detail[k];
    if (k === "tags" && typeof v === "string") {
      try {
        v = JSON.parse(v);
      } catch {
        v = [];
      }
    }
    out[k] = v ?? null;
  }
  return out;
}

/**
 * 履歴の1行を項目にする。載せない物(占有の出入り・質問の動き・載せる欄の無い更新)は null。
 * 起票は題名だけ、更新は後の値だけ(変える前は記録が無い)、状態の変更は前と後が分かる
 */
function fromActivity(r: ActRow): Base | null {
  const detail = parse(r.detail) ?? {};
  const base = { key: `a:${r.id}`, at: r.created_at, actor: r.actor, taskId: r.task_id, seq: r.seq };
  if (r.action === "create") {
    const title = typeof detail.title === "string" ? detail.title : r.title;
    return { ...base, kind: "task_add", title, after: { title } };
  }
  if (r.action === "status_change") {
    const from = String(detail.from ?? "");
    const to = String(detail.to ?? "");
    // 理由つき(回答・差し戻しなど台帳が動かした物)・判断待ちの出入り・作業中の出入り(占有)・起票の時の記録は載せない
    if (detail.reason || !from || !to || [from, to].some((s) => s === "waiting" || s === "doing")) return null;
    return { ...base, kind: "task_change", title: r.title, before: { status: from }, after: { status: to } };
  }
  if (detail.reason) return null;
  const after = trackedOf(detail);
  if (typeof after.waitingFor === "string" && after.waitingFor.startsWith("質問:")) delete after.waitingFor;
  if (Object.keys(after).length === 0) return null;
  return { ...base, kind: "task_change", title: r.title, before: null, after, beforeUnknown: true };
}

function fromNote(r: NoteRow): Base {
  return {
    key: `n:${r.id}`,
    kind: "note_add",
    at: r.created_at,
    actor: r.created_by,
    title: r.label,
    noteId: r.id,
    date: r.date,
    after: { label: r.label, ...(r.end_date ? { endDate: r.end_date } : {}), ...(r.yearly ? { yearly: true } : {}) },
  };
}

/** AI の名前の範囲(ai: で始まる物)。LIKE より索引が効く */
const AI_FROM = "ai:";
const AI_TO = "ai;";

/** 記録を始める前の30日の、AI が人間の物を足した・変えた履歴。id を渡すと、その1件だけ */
function backfill(now: number, only?: { act?: number; note?: number }): Base[] {
  const since = recordingSince();
  const from = new Date(now - AI_CHANGE_BACKFILL_DAYS * 86_400_000).toISOString();
  if (since <= from) return [];
  const db = getDb();
  const out: Base[] = [];
  if (!only || only.act !== undefined) {
    const acts = db.all<ActRow>(sql`SELECT a.id, a.task_id, a.actor, a.action, a.detail, a.created_at, t.seq, t.title
      FROM activity_log a JOIN tasks t ON t.id = a.task_id
      WHERE a.action IN ('create', 'update', 'status_change') AND a.actor >= ${AI_FROM} AND a.actor < ${AI_TO}
        AND a.created_at >= ${from} AND a.created_at < ${since} AND t.assignee_type <> 'ai'
        ${only?.act !== undefined ? sql`AND a.id = ${only.act}` : sql``}
      ORDER BY a.created_at DESC, a.id DESC LIMIT ${AI_CHANGE_LIST_MAX * 3}`);
    for (const r of acts) {
      const item = fromActivity(r);
      if (item) out.push(item);
    }
  }
  if (!only || only.note !== undefined) {
    const notes = db.all<NoteRow>(sql`SELECT id, date, label, end_date, yearly, created_at, created_by FROM day_notes
      WHERE created_by >= ${AI_FROM} AND created_by < ${AI_TO} AND created_at >= ${from} AND created_at < ${since}
        ${only?.note !== undefined ? sql`AND id = ${only.note}` : sql``}
      ORDER BY created_at DESC LIMIT ${AI_CHANGE_LIST_MAX}`);
    out.push(...notes.map(fromNote));
  }
  return out;
}

function reviewsOf(keys: string[]): Map<string, ReviewRow> {
  const out = new Map<string, ReviewRow>();
  if (keys.length === 0) return out;
  for (let i = 0; i < keys.length; i += 400) {
    const part = keys.slice(i, i + 400);
    const rows = getDb().all<ReviewRow>(sql`SELECT key, seen_at, note FROM ai_change_reviews WHERE key IN (${sql.join(
      part.map((k) => sql`${k}`),
      sql`, `
    )})`);
    for (const r of rows) out.set(r.key, r);
  }
  return out;
}

/** 聞き取りの会話から足した物の、元の会話(task_ids・note_ids に入っている会話)。voice.db が無ければ探さない */
function voiceSources(items: Base[]): { tasks: Map<string, AiChangeSource>; notes: Map<number, AiChangeSource> } {
  const tasks = new Map<string, AiChangeSource>();
  const notes = new Map<number, AiChangeSource>();
  const adds = items.filter((i) => i.kind === "task_add" || i.kind === "note_add");
  if (adds.length === 0 || !fs.existsSync(voiceDbPath())) return { tasks, notes };
  // 足した物より前に始まった会話だけを探す(余白を2週間とる)
  const oldest = adds.reduce((m, i) => (i.at < m ? i.at : m), adds[0].at);
  const from = new Date(Date.parse(oldest) - 14 * 86_400_000).toISOString();
  const rows = getVoiceDb().all<{ id: number; started_at: string; title: string | null; task_ids: string | null; note_ids: string | null }>(
    sql`SELECT id, started_at, title, task_ids, note_ids FROM voice_conversations
      WHERE state <> 'merged' AND last_at >= ${from} AND (coalesce(task_ids, '[]') <> '[]' OR coalesce(note_ids, '[]') <> '[]')
      ORDER BY started_at`
  );
  for (const r of rows) {
    const src: AiChangeSource = { conversationId: r.id, date: new Date(r.started_at).toLocaleDateString("sv-SE"), title: r.title ?? "(題名なし)" };
    const list = (raw: string | null): unknown[] => {
      try {
        const v = raw ? JSON.parse(raw) : [];
        return Array.isArray(v) ? v : [];
      } catch {
        return [];
      }
    };
    for (const id of list(r.task_ids)) if (typeof id === "string" && !tasks.has(id)) tasks.set(id, src);
    for (const id of list(r.note_ids)) if (Number.isInteger(id) && !notes.has(id as number)) notes.set(id as number, src);
  }
  return { tasks, notes };
}

/** まだあるタスクと注記 */
function existing(items: Base[]): { tasks: Set<string>; notes: Set<number> } {
  const db = getDb();
  const taskIds = [...new Set(items.map((i) => i.taskId).filter((v): v is string => !!v))];
  const noteIds = [...new Set(items.map((i) => i.noteId).filter((v): v is number => v !== undefined))];
  const tasks = new Set<string>();
  const notes = new Set<number>();
  for (let i = 0; i < taskIds.length; i += 400) {
    const part = taskIds.slice(i, i + 400);
    for (const r of db.all<{ id: string }>(sql`SELECT id FROM tasks WHERE id IN (${sql.join(part.map((v) => sql`${v}`), sql`, `)})`)) tasks.add(r.id);
  }
  for (let i = 0; i < noteIds.length; i += 400) {
    const part = noteIds.slice(i, i + 400);
    for (const r of db.all<{ id: number }>(sql`SELECT id FROM day_notes WHERE id IN (${sql.join(part.map((v) => sql`${v}`), sql`, `)})`)) notes.add(r.id);
  }
  return { tasks, notes };
}

function finish(items: Base[], withSources: boolean): AiChangeItem[] {
  const aliases = getAiAliases();
  const secretary = secretaryName();
  const reviews = reviewsOf(items.map((i) => i.key));
  const src = withSources ? voiceSources(items) : null;
  const alive = withSources ? existing(items) : null;
  return items.map((i) => {
    const r = reviews.get(i.key);
    const source =
      src && i.kind === "task_add" && i.taskId ? src.tasks.get(i.taskId) : src && i.kind === "note_add" && i.noteId !== undefined ? src.notes.get(i.noteId) : undefined;
    const gone =
      alive && ((i.kind === "task_add" || i.kind === "task_change" || i.kind === "clone_answer") && i.taskId ? !alive.tasks.has(i.taskId) : i.kind === "note_add" && i.noteId !== undefined ? !alive.notes.has(i.noteId) : false);
    return {
      ...i,
      // 秘書(#1261 の段3。#1371 で秘書にまとめた)の答えは、秘書の呼び名で出す
      actorLabel: i.actor === "clone" ? secretary : aiDisplayName(i.actor.replace(/^ai:/, ""), aliases),
      ...(source ? { source } : {}),
      seenAt: r?.seen_at ?? null,
      note: r?.note ?? null,
      text: describeAiChange(i, aliases),
      ...(gone ? { gone: true as const } : {}),
    };
  });
}

/** 記録の行(見ていない物だけ、か全部)。新しい順 */
function recorded(all: boolean): Base[] {
  const rows = getDb().all<ChangeRow>(sql`SELECT c.* FROM ai_changes c
    ${all ? sql`` : sql`LEFT JOIN ai_change_reviews r ON r.key = 'c:' || c.id WHERE r.seen_at IS NULL`}
    ORDER BY c.at DESC, c.id DESC LIMIT ${AI_CHANGE_LIST_MAX}`);
  return rows.map(fromChange);
}

/** 一覧。既定は見ていない物だけ、all なら見た物も。新しい順に200件まで */
export function listAiChanges(opts: { all?: boolean; now?: number } = {}): AiChangeItem[] {
  const now = opts.now ?? Date.now();
  const merged = [...recorded(!!opts.all), ...backfill(now)];
  merged.sort((a, b) => (a.at === b.at ? b.key.localeCompare(a.key) : a.at < b.at ? 1 : -1));
  const reviews = reviewsOf(merged.map((i) => i.key));
  const shown = (opts.all ? merged : merged.filter((i) => !reviews.get(i.key)?.seen_at)).slice(0, AI_CHANGE_LIST_MAX);
  return finish(shown, true);
}

/** 見ていない物の数(AI の画面の「AI が変えた物(N)」) */
export function unseenAiChangeCount(now = Date.now()): number {
  const db = getDb();
  const rec =
    db.get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM ai_changes c LEFT JOIN ai_change_reviews r ON r.key = 'c:' || c.id WHERE r.seen_at IS NULL`)?.n ?? 0;
  const old = backfill(now);
  const reviews = reviewsOf(old.map((i) => i.key));
  return rec + old.filter((i) => !reviews.get(i.key)?.seen_at).length;
}

function baseByKey(key: string, now: number): Base | null {
  const m = /^([can]):(\d{1,12})$/.exec(key);
  if (!m) return null;
  const id = Number(m[2]);
  if (m[1] === "c") {
    const row = getDb().get<ChangeRow | undefined>(sql`SELECT * FROM ai_changes WHERE id = ${id}`);
    return row ? fromChange(row) : null;
  }
  return backfill(now, m[1] === "a" ? { act: id } : { note: id })[0] ?? null;
}

/** key の項目を1件だけ読む。無い(または載せない)物は null */
export function aiChangeByKey(key: string, now = Date.now()): AiChangeItem | null {
  const base = baseByKey(key, now);
  return base ? finish([base], false)[0] : null;
}

/** 見た印を付ける。無い key は飛ばす。印を付けた数を返す */
export function markAiChangesSeen(keys: unknown, now = Date.now()): number {
  if (!Array.isArray(keys) || keys.length === 0 || keys.length > 500 || keys.some((k) => typeof k !== "string")) {
    throw new ValidationError("keys は項目の key の配列で送ってください(500件まで)");
  }
  const at = new Date(now).toISOString();
  let n = 0;
  for (const key of new Set(keys as string[])) {
    if (!baseByKey(key, now)) continue;
    getDb().run(sql`INSERT INTO ai_change_reviews (key, seen_at) VALUES (${key}, ${at})
      ON CONFLICT(key) DO UPDATE SET seen_at = coalesce(ai_change_reviews.seen_at, excluded.seen_at)`);
    n++;
  }
  return n;
}

/**
 * AI への一言を書く(300字まで)。空なら消す(その AI は、もう読まない)。
 * 読む AI は、その項目を書いた AI(作業用の子は受付の親)。what は、何の件かの1文(覚え書きに添える)
 */
export function setAiChangeNote(key: unknown, text: unknown, now = Date.now()): { key: string; note: string | null; target: string | null } | null {
  if (typeof key !== "string") throw new ValidationError("key を送ってください");
  if (typeof text !== "string") throw new ValidationError("text を文字で送ってください(空で消す)");
  const note = text.trim();
  if (note.length > AI_CHANGE_NOTE_MAX) throw new ValidationError(`一言は${AI_CHANGE_NOTE_MAX}字までです`);
  const db = getDb();
  if (!note) {
    const had = db.get<{ key: string } | undefined>(sql`SELECT key FROM ai_change_reviews WHERE key = ${key}`);
    if (!had) return aiChangeByKey(key, now) ? { key, note: null, target: null } : null;
    db.run(sql`UPDATE ai_change_reviews SET note = NULL, note_at = NULL WHERE key = ${key}`);
    return { key, note: null, target: null };
  }
  const item = aiChangeByKey(key, now);
  if (!item) return null;
  const target = aiFamilyRoot(item.actor);
  const at = new Date(now).toISOString();
  db.run(sql`INSERT INTO ai_change_reviews (key, note, note_at, target, what) VALUES (${key}, ${note}, ${at}, ${target}, ${item.text})
    ON CONFLICT(key) DO UPDATE SET note = excluded.note, note_at = excluded.note_at, target = excluded.target, what = excluded.what`);
  return { key, note, target };
}

export interface AiLesson {
  at: string;
  what: string;
  note: string;
}

/** その AI の覚え書き(人間の一言)。新しい順に20件。作業用の子は、受付の親の物を読む */
export function lessonsFor(actor: string): AiLesson[] {
  if (!actor.startsWith("ai:")) return [];
  const target = aiFamilyRoot(actor);
  return getDb().all<AiLesson>(sql`SELECT note_at AS at, what, note FROM ai_change_reviews
    WHERE target = ${target} AND note IS NOT NULL ORDER BY note_at DESC, rowid DESC LIMIT ${AI_LESSONS_MAX}`);
}

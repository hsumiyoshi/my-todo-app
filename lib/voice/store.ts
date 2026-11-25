import crypto from "node:crypto";
import Database from "better-sqlite3";
import { sql, type SQL } from "drizzle-orm";
import { safeEqual } from "../auth";
import { ValidationError } from "../tasks";
import { getVoiceDb } from "./db";
import {
  GAP_SEC,
  MAX_LEN,
  OMI_LIMITS,
  type DigestKind,
  type OmiSummary,
  type VoiceConversation,
  type VoiceDigest,
  type VoiceHit,
  type VoiceSegment,
  type VoiceState,
} from "./model";

export * from "./model";

/**
 * 聞き取り(#398): Omi アプリが話すそばから送る文字起こし(webhook)を受け、会話ごとにまとめて残す。
 * 聞き取りAIが、区切れた会話を読んで要約し、やることを my-todo に起票する
 */

/** 1回に受ける文の数・1文の長さの上限(壊れた送り方で表を膨らませない) */
const MAX_SEGMENTS = 500;
const MAX_TEXT = 5000;

interface ConvRow {
  id: number;
  state: VoiceState;
  started_at: string;
  last_at: string;
  chars: number;
  title: string | null;
  summary: string | null;
  task_ids: string | null;
  processed_by: string | null;
  processed_at: string | null;
  keep: number;
  note_ids: string | null;
}

interface SegRow {
  id: number;
  conversation_id: number;
  omi_id: string | null;
  text: string;
  speaker: string | null;
  is_user: number;
  start_sec: number | null;
  end_sec: number | null;
  received_at: string;
}

const toSegment = (r: SegRow): VoiceSegment => ({
  id: r.id,
  text: r.text,
  speaker: r.speaker,
  isUser: r.is_user === 1,
  startSec: r.start_sec,
  endSec: r.end_sec,
  receivedAt: r.received_at,
});

function segmentsOf(id: number): VoiceSegment[] {
  return getVoiceDb().all<SegRow>(sql`SELECT * FROM voice_segments WHERE conversation_id = ${id} ORDER BY id`).map(toSegment);
}

/** 列に JSON で入れた配列を読む(壊れていれば空) */
function jsonList<T>(raw: string | null, keep: (x: unknown) => x is T): T[] {
  try {
    const a = raw ? JSON.parse(raw) : [];
    return Array.isArray(a) ? a.filter(keep) : [];
  } catch {
    return [];
  }
}

function toConversation(r: ConvRow, withSegments: boolean): VoiceConversation {
  const segs = segmentsOf(r.id);
  const span = spanOf(r);
  return {
    id: r.id,
    state: r.state,
    startedAt: r.started_at,
    lastAt: r.last_at,
    chars: r.chars,
    title: r.title,
    summary: r.summary,
    taskIds: jsonList(r.task_ids, (x): x is string => typeof x === "string"),
    noteIds: jsonList(r.note_ids, (x): x is number => Number.isInteger(x)),
    keep: r.keep === 1,
    processedBy: r.processed_by,
    processedAt: r.processed_at,
    preview: segs.map((s) => s.text).join(" ").slice(0, 80),
    omi: omiBetween(span.from, span.to),
    ...(withSegments ? { segments: segs } : {}),
  };
}

// ---- Omi の送り先の鍵 ----

/** 送り先の URL に付ける鍵。無ければ作る。画面(人間だけ)に出し、Omi アプリに貼ってもらう */
export function webhookKey(): string {
  const db = getVoiceDb();
  const row = db.get<{ value: string }>(sql`SELECT value FROM voice_meta WHERE key = 'webhook_key'`);
  if (row) return row.value;
  return rotateWebhookKey();
}

/** 鍵を作り直す(前の鍵は使えなくなる) */
export function rotateWebhookKey(): string {
  const key = crypto.randomBytes(24).toString("base64url");
  getVoiceDb().run(sql`INSERT INTO voice_meta (key, value) VALUES ('webhook_key', ${key}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
  return key;
}

export function webhookKeyMatches(given: unknown): boolean {
  if (typeof given !== "string" || !given) return false;
  const row = getVoiceDb().get<{ value: string }>(sql`SELECT value FROM voice_meta WHERE key = 'webhook_key'`);
  return !!row && safeEqual(given, row.value);
}

// ---- 受ける ----

/** 区切る間(秒)。E2E は VOICE_GAP_SEC で縮める(2分待たずに試すため) */
export function gapSec(): number {
  const v = Number(process.env.VOICE_GAP_SEC);
  return Number.isFinite(v) && v > 0 ? v : GAP_SEC;
}

/** 新しい文が gapSec() 来ていない会話を区切る */
export function closeIdle(now = new Date()): void {
  const cut = new Date(now.getTime() - gapSec() * 1000).toISOString();
  getVoiceDb().run(sql`UPDATE voice_conversations SET state = 'closed' WHERE state = 'open' AND last_at < ${cut}`);
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * Omi の文字起こしの webhook({ segments: [{ id, text, speaker, is_user, start, end }], session_id })を受ける。
 * 同じ id の文は1回だけ残す(Omi は届かなかった時に送り直す)。空の文は捨てる
 */
export function receiveSegments(body: unknown, now = new Date()): { added: number; conversationId: number | null } {
  const raw = body && typeof body === "object" ? (body as Record<string, unknown>).segments : undefined;
  if (!Array.isArray(raw)) throw new ValidationError("segments が配列ではありません");
  if (raw.length > MAX_SEGMENTS) throw new ValidationError(`1回に受けられるのは${MAX_SEGMENTS}文までです`);
  const segs = raw
    .map((x) => (x && typeof x === "object" ? (x as Record<string, unknown>) : null))
    .filter((x): x is Record<string, unknown> => !!x && typeof x.text === "string" && x.text.trim() !== "")
    .map((x) => ({
      omiId: typeof x.id === "string" && x.id ? x.id.slice(0, 100) : null,
      text: (x.text as string).trim().slice(0, MAX_TEXT),
      speaker: typeof x.speaker === "string" ? x.speaker.slice(0, 40) : null,
      isUser: x.is_user === true,
      start: num(x.start),
      end: num(x.end),
    }));
  if (segs.length === 0) return { added: 0, conversationId: null };
  const db = getVoiceDb();
  const at = now.toISOString();
  return db.transaction((tx) => {
    closeIdle(now);
    let conv = tx.get<{ id: number }>(sql`SELECT id FROM voice_conversations WHERE state = 'open' ORDER BY id DESC LIMIT 1`);
    if (!conv) {
      tx.run(sql`INSERT INTO voice_conversations (state, started_at, last_at) VALUES ('open', ${at}, ${at})`);
      conv = tx.get<{ id: number }>(sql`SELECT last_insert_rowid() AS id`)!;
    }
    let added = 0;
    let chars = 0;
    for (const s of segs) {
      const r = tx.run(sql`INSERT OR IGNORE INTO voice_segments (conversation_id, omi_id, text, speaker, is_user, start_sec, end_sec, received_at)
        VALUES (${conv.id}, ${s.omiId}, ${s.text}, ${s.speaker}, ${s.isUser ? 1 : 0}, ${s.start}, ${s.end}, ${at})`);
      if (r.changes > 0) {
        added++;
        chars += s.text.length;
      }
    }
    if (added > 0) tx.run(sql`UPDATE voice_conversations SET last_at = ${at}, chars = chars + ${chars} WHERE id = ${conv.id}`);
    return { added, conversationId: conv.id };
  });
}

// ---- Omi が作った要約(#813) ----

/**
 * Omi の会話と、こちらの会話を、時刻の重なりで結ぶ。こちらの時刻は文が届いた時刻なので、前後に少し幅を持たせる(秒)。
 * 区切りの間(2分)より短くし、隣の会話の要約まで拾わないようにする
 */
export const OMI_MARGIN_SEC = 60;

interface OmiRow {
  id: number;
  omi_id: string;
  started_at: string;
  finished_at: string;
  title: string | null;
  overview: string | null;
  emoji: string | null;
  category: string | null;
  action_items: string | null;
  events: string | null;
  apps: string | null;
  received_at: string;
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);

const toOmi = (r: OmiRow): OmiSummary => ({
  id: r.id,
  omiId: r.omi_id,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
  title: r.title,
  overview: r.overview,
  emoji: r.emoji,
  category: r.category,
  actionItems: jsonList(r.action_items, (x): x is OmiSummary["actionItems"][number] => isObj(x) && typeof x.description === "string"),
  events: jsonList(r.events, (x): x is OmiSummary["events"][number] => isObj(x) && typeof x.title === "string"),
  apps: jsonList(r.apps, (x): x is OmiSummary["apps"][number] => isObj(x) && typeof x.content === "string"),
  receivedAt: r.received_at,
});

const shift = (iso: string, sec: number) => new Date(Date.parse(iso) + sec * 1000).toISOString();

/** こちらの会話が、Omi の要約を探す時刻の幅 */
function spanOf(r: { started_at: string; last_at: string }): { from: string; to: string } {
  return { from: shift(r.started_at, -OMI_MARGIN_SEC), to: shift(r.last_at, OMI_MARGIN_SEC) };
}

/** from〜to と時刻が重なる Omi の要約(始まりの順) */
function omiBetween(from: string, to: string): OmiSummary[] {
  return getVoiceDb()
    .all<OmiRow>(sql`SELECT * FROM voice_omi_summaries WHERE started_at <= ${to} AND finished_at >= ${from} ORDER BY started_at, id`)
    .map(toOmi);
}

/** 即時送信の { segments } ではなく、会話ができた時の送り(Memory Creation Webhook)か。同じ送り先で受けるので、形で見分ける */
export function isOmiConversation(body: unknown): boolean {
  return isObj(body) && ("structured" in body || "transcript_segments" in body);
}

const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const iso = (v: unknown): string | null => {
  if (typeof v !== "string" || !v) return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};
const arr = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);

/**
 * Omi が会話の終わりに送る、会話の丸ごと({ id, started_at, finished_at, transcript_segments, structured, discarded, ... })を受ける。
 * 残すのは structured(題名・要約・やる事・予定)と、Omi のアプリの結果だけ。全文(transcript_segments)は残さない。
 * 全文は即時送信で届いているので、同じ中身を2つ持たないため
 * 同じ id の会話は書き直す(Omi は作り直した要約や、試しの送りを同じ id で送る)。Omi が捨てた会話(discarded)は消す
 */
export function receiveOmiConversation(body: unknown, now = new Date()): { stored: boolean; id: number | null } {
  if (!isOmiConversation(body)) throw new ValidationError("Omi の会話(structured)ではありません");
  const b = body as Record<string, unknown>;
  const omiId = str(b.id, 100);
  if (!omiId) throw new ValidationError("会話の id がありません");
  const db = getVoiceDb();
  if (b.discarded === true) {
    db.run(sql`DELETE FROM voice_omi_summaries WHERE omi_id = ${omiId}`);
    return { stored: false, id: null };
  }
  const s = isObj(b.structured) ? b.structured : {};
  const title = str(s.title, OMI_LIMITS.title);
  const overview = str(s.overview, OMI_LIMITS.overview);
  const actionItems = arr(s.action_items, OMI_LIMITS.items)
    .map((x) => (typeof x === "string" ? { description: x } : isObj(x) ? x : {}))
    .map((x) => ({ description: str(x.description, OMI_LIMITS.item), completed: x.completed === true }))
    .filter((x): x is OmiSummary["actionItems"][number] => !!x.description);
  const events = arr(s.events, OMI_LIMITS.events)
    .filter(isObj)
    .map((x) => ({ title: str(x.title, OMI_LIMITS.item), start: iso(x.start), duration: num(x.duration), description: str(x.description, OMI_LIMITS.item) }))
    .filter((x): x is OmiSummary["events"][number] => !!x.title);
  // 見本は apps_response。Omi の中では apps_results とも書くので、両方を読む
  const apps = [...arr(b.apps_response, OMI_LIMITS.apps), ...arr(b.apps_results, OMI_LIMITS.apps)]
    .map((x) => (typeof x === "string" ? { content: x } : isObj(x) ? x : {}))
    .map((x) => ({ app: str(x.app_id ?? x.app, 100), content: str(x.content, OMI_LIMITS.app) }))
    .filter((x): x is OmiSummary["apps"][number] => !!x.content)
    .slice(0, OMI_LIMITS.apps);
  if (!title && !overview && actionItems.length === 0 && events.length === 0 && apps.length === 0) return { stored: false, id: null };
  const a = iso(b.started_at) ?? iso(b.created_at) ?? now.toISOString();
  const z = iso(b.finished_at) ?? a;
  const [startedAt, finishedAt] = a <= z ? [a, z] : [z, a];
  db.run(sql`INSERT INTO voice_omi_summaries (omi_id, started_at, finished_at, title, overview, emoji, category, action_items, events, apps, received_at)
    VALUES (${omiId}, ${startedAt}, ${finishedAt}, ${title}, ${overview}, ${str(s.emoji, OMI_LIMITS.emoji)}, ${str(s.category, OMI_LIMITS.category)},
      ${JSON.stringify(actionItems)}, ${JSON.stringify(events)}, ${JSON.stringify(apps)}, ${now.toISOString()})
    ON CONFLICT(omi_id) DO UPDATE SET started_at = excluded.started_at, finished_at = excluded.finished_at, title = excluded.title,
      overview = excluded.overview, emoji = excluded.emoji, category = excluded.category, action_items = excluded.action_items,
      events = excluded.events, apps = excluded.apps, received_at = excluded.received_at`);
  const row = db.get<{ id: number }>(sql`SELECT id FROM voice_omi_summaries WHERE omi_id = ${omiId}`)!;
  return { stored: true, id: row.id };
}

/** こちらに全文の無い、Omi の要約だけの会話か(即時送信が動いていなかった時の会話) */
function hasConversation(o: OmiRow): boolean {
  const from = shift(o.started_at, -OMI_MARGIN_SEC);
  const to = shift(o.finished_at, OMI_MARGIN_SEC);
  return !!getVoiceDb().get(sql`SELECT 1 FROM voice_conversations WHERE started_at <= ${to} AND last_at >= ${from} LIMIT 1`);
}

/**
 * Omi の要約だけが届いた会話(新しい順)。人間の画面の一覧に、こちらの会話と並べて出す。
 * q は題名と要約に、全部の言葉が入る物。from〜to は始まりの日(日本時間)。残す印は付けられないので、kept の時は返さない
 */
export function omiOnlySummaries(input: SearchInput): OmiSummary[] {
  if (input.kept === true) return [];
  const q = typeof input.q === "string" ? input.q.trim().slice(0, 100) : "";
  const terms = q ? q.split(/\s+/).slice(0, 5) : [];
  const from = day(input.from, "from");
  const to = day(input.to, "to");
  const conds: SQL[] = [sql`1 = 1`];
  for (const t of terms) {
    const p = like(t);
    conds.push(sql`(title LIKE ${p} ESCAPE '\\' OR overview LIKE ${p} ESCAPE '\\')`);
  }
  if (from) conds.push(sql`started_at >= ${dayStart(from)}`);
  if (to) conds.push(sql`started_at < ${dayStart(addDays(to, 1))}`);
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
  return getVoiceDb()
    .all<OmiRow>(sql`SELECT * FROM voice_omi_summaries WHERE ${sql.join(conds, sql` AND `)} ORDER BY started_at DESC, id DESC LIMIT ${limit * 2}`)
    .filter((o) => !hasConversation(o))
    .slice(0, limit)
    .map(toOmi);
}

/** Omi の要約を1件消す。人間の画面だけ(要約だけの会話を消す時) */
export function deleteOmiSummary(id: number): boolean {
  return getVoiceDb().run(sql`DELETE FROM voice_omi_summaries WHERE id = ${id}`).changes > 0;
}

// ---- 読む ----

/** 新しい会話から。人間の画面の一覧 */
export function listConversations(limit = 50, now = new Date()): VoiceConversation[] {
  closeIdle(now);
  return getVoiceDb()
    .all<ConvRow>(sql`SELECT * FROM voice_conversations ORDER BY id DESC LIMIT ${Math.min(Math.max(limit, 1), 200)}`)
    .map((r) => toConversation(r, false));
}

export function getConversation(id: number, now = new Date()): VoiceConversation | null {
  closeIdle(now);
  const r = getVoiceDb().get<ConvRow>(sql`SELECT * FROM voice_conversations WHERE id = ${id}`);
  return r ? toConversation(r, true) : null;
}

/** 区切れて、まだ要約していない会話(古い順)。聞き取りAIが読む */
export function pendingConversations(limit = 5, now = new Date()): VoiceConversation[] {
  closeIdle(now);
  return getVoiceDb()
    .all<ConvRow>(sql`SELECT * FROM voice_conversations WHERE state = 'closed' ORDER BY id LIMIT ${Math.min(Math.max(limit, 1), 20)}`)
    .map((r) => toConversation(r, true));
}

export function pendingCount(now = new Date()): number {
  closeIdle(now);
  return getVoiceDb().get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM voice_conversations WHERE state = 'closed'`)!.n;
}

// ---- 要約を残す・消す ----

function text(v: unknown, name: string, max: number): string {
  if (typeof v !== "string" || v.trim() === "") throw new ValidationError(`${name}を書いてください`);
  const t = v.trim();
  if (t.length > max) throw new ValidationError(`${name}は${max}字までです`);
  return t;
}

/** 聞き取りAIが、区切れた会話の題名・要約・起票したタスク・付けた日付の注記を残す */
export function markProcessed(
  id: number,
  input: { title?: unknown; summary?: unknown; task_ids?: unknown; note_ids?: unknown },
  actor: string,
  now = new Date()
): VoiceConversation {
  closeIdle(now);
  const db = getVoiceDb();
  const r = db.get<ConvRow>(sql`SELECT * FROM voice_conversations WHERE id = ${id}`);
  if (!r) throw new ValidationError("会話が見つかりません");
  if (r.state === "open") throw new ValidationError("この会話はまだ続いています。区切れてから要約してください");
  if (r.state === "processed") throw new ValidationError("この会話は、もう要約してあります");
  const title = text(input.title, "題名", MAX_LEN.title);
  const summary = text(input.summary, "要約", MAX_LEN.summary);
  const ids = input.task_ids === undefined ? [] : input.task_ids;
  if (!Array.isArray(ids) || ids.length > 20 || ids.some((x) => typeof x !== "string" || !x))
    throw new ValidationError("task_ids は起票したタスクのIDの配列で送ってください(20件まで)");
  const notes = input.note_ids === undefined ? [] : input.note_ids;
  if (!Array.isArray(notes) || notes.length > 20 || notes.some((x) => !Number.isInteger(x) || (x as number) <= 0))
    throw new ValidationError("note_ids は付けた日付の注記のIDの配列で送ってください(20件まで)");
  db.run(sql`UPDATE voice_conversations SET state = 'processed', title = ${title}, summary = ${summary}, task_ids = ${JSON.stringify(ids)},
    note_ids = ${JSON.stringify(notes)}, processed_by = ${actor}, processed_at = ${now.toISOString()} WHERE id = ${id}`);
  return getConversation(id, now)!;
}

/**
 * 会話を消す(全文ごと)。人間の画面だけ。
 * 時刻の重なる Omi の要約も消す(要約も会話の中身なので、全文を消して要約だけ残ると、消したつもりの話が残る。#813)
 */
export function deleteConversation(id: number): boolean {
  const db = getVoiceDb();
  return db.transaction((tx) => {
    const r = tx.get<ConvRow>(sql`SELECT * FROM voice_conversations WHERE id = ${id}`);
    if (r) {
      const span = spanOf(r);
      tx.run(sql`DELETE FROM voice_omi_summaries WHERE started_at <= ${span.to} AND finished_at >= ${span.from}`);
    }
    tx.run(sql`DELETE FROM voice_segments WHERE conversation_id = ${id}`);
    return tx.run(sql`DELETE FROM voice_conversations WHERE id = ${id}`).changes > 0;
  });
}

// ---- 残す(#398 の F) ----

/** 人間が「残す」にした会話は、毎日のバックアップに入る */
export function setKeep(id: number, keep: boolean): VoiceConversation | null {
  const r = getVoiceDb().run(sql`UPDATE voice_conversations SET keep = ${keep ? 1 : 0} WHERE id = ${id}`);
  return r.changes > 0 ? getConversation(id) : null;
}

/**
 * バックアップの写し(タスクの台帳を VACUUM INTO した使い捨てのファイル)に、残す会話だけを足す。
 * 動いている todo.db には足さない。足した会話の数を返す
 */
export function copyKeptInto(file: string): number {
  const db = getVoiceDb();
  const convs = db.all<ConvRow>(sql`SELECT * FROM voice_conversations WHERE keep = 1 ORDER BY id`);
  const out = new Database(file);
  try {
    out.exec(`
      CREATE TABLE IF NOT EXISTS voice_kept_conversations (id INTEGER PRIMARY KEY, started_at TEXT, last_at TEXT, title TEXT, summary TEXT, task_ids TEXT, note_ids TEXT);
      CREATE TABLE IF NOT EXISTS voice_kept_segments (id INTEGER PRIMARY KEY, conversation_id INTEGER, text TEXT, speaker TEXT, is_user INTEGER, start_sec REAL, end_sec REAL);
      CREATE TABLE IF NOT EXISTS voice_kept_omi (id INTEGER PRIMARY KEY, started_at TEXT, finished_at TEXT, title TEXT, overview TEXT, emoji TEXT, category TEXT, action_items TEXT, events TEXT, apps TEXT);
    `);
    // 残す会話と時刻の重なる Omi の要約も入れる(#813)。2つの会話にまたがる要約は1回だけ
    const addOmi = out.prepare(
      "INSERT OR IGNORE INTO voice_kept_omi (id, started_at, finished_at, title, overview, emoji, category, action_items, events, apps) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    );
    const addConv = out.prepare(
      "INSERT INTO voice_kept_conversations (id, started_at, last_at, title, summary, task_ids, note_ids) VALUES (?, ?, ?, ?, ?, ?, ?)"
    );
    const addSeg = out.prepare(
      "INSERT INTO voice_kept_segments (id, conversation_id, text, speaker, is_user, start_sec, end_sec) VALUES (?, ?, ?, ?, ?, ?, ?)"
    );
    out.transaction(() => {
      for (const c of convs) {
        addConv.run(c.id, c.started_at, c.last_at, c.title, c.summary, c.task_ids, c.note_ids);
        for (const s of db.all<SegRow>(sql`SELECT * FROM voice_segments WHERE conversation_id = ${c.id} ORDER BY id`))
          addSeg.run(s.id, s.conversation_id, s.text, s.speaker, s.is_user, s.start_sec, s.end_sec);
        const span = spanOf(c);
        for (const o of db.all<OmiRow>(sql`SELECT * FROM voice_omi_summaries WHERE started_at <= ${span.to} AND finished_at >= ${span.from}`))
          addOmi.run(o.id, o.started_at, o.finished_at, o.title, o.overview, o.emoji, o.category, o.action_items, o.events, o.apps);
      }
    })();
  } finally {
    out.close();
  }
  return convs.length;
}

// ---- 言葉で探す(#398 の C・D) ----

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** 日本時間の日付 → その日の0時(UTC の ISO)。サーバーの時間帯に頼らない */
const dayStart = (d: string) => new Date(`${d}T00:00:00+09:00`).toISOString();
const addDays = (d: string, n: number) => new Date(new Date(`${d}T00:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);
/** ISO の時刻 → 日本時間の日付 */
export const jstDay = (iso: string) => new Date(iso).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });

function day(v: unknown, name: string): string | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "string" || !DAY.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`)))
    throw new ValidationError(`${name}は YYYY-MM-DD で送ってください`);
  return v;
}

/** LIKE の % と _ を、ただの文字として探す */
const like = (t: string) => `%${t.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;

const SNIPPET = 24;
function snippetOf(text: string, term: string): string | null {
  const i = text.toLowerCase().indexOf(term.toLowerCase());
  if (i < 0) return null;
  const from = Math.max(0, i - SNIPPET);
  const to = Math.min(text.length, i + term.length + SNIPPET);
  return `${from > 0 ? "…" : ""}${text.slice(from, to)}${to < text.length ? "…" : ""}`;
}

/** 全文の中で当たった文は3つまで(話した順)。題名と要約に当たれば、それも1つずつ付ける */
const MAX_SEGMENT_HITS = 3;
function hitsOf(c: VoiceConversation, terms: string[]): VoiceHit[] {
  const first = (text: string | null) => {
    for (const t of terms) {
      const s = text ? snippetOf(text, t) : null;
      if (s) return s;
    }
    return null;
  };
  const hits: VoiceHit[] = [];
  const title = first(c.title);
  if (title) hits.push({ field: "title", snippet: title });
  const summary = first(c.summary);
  if (summary) hits.push({ field: "summary", snippet: summary });
  for (const s of c.segments ?? []) {
    if (hits.filter((h) => h.field === "segment").length >= MAX_SEGMENT_HITS) break;
    const snippet = first(s.text);
    if (snippet) hits.push({ field: "segment", segmentId: s.id, snippet });
  }
  return hits;
}

export interface SearchInput {
  q?: unknown;
  from?: unknown;
  to?: unknown;
  kept?: unknown;
  limit?: number;
}

/**
 * 会話を探す。q は空白で区切った言葉が全部入る物(題名・要約・全文のどこか)。from〜to は日本時間の日付(両端を含む)。
 * kept=true なら「残す」にした会話だけ。新しい順
 */
export function searchConversations(input: SearchInput, now = new Date()): VoiceConversation[] {
  closeIdle(now);
  const q = typeof input.q === "string" ? input.q.trim().slice(0, 100) : "";
  const terms = q ? q.split(/\s+/).slice(0, 5) : [];
  const from = day(input.from, "from");
  const to = day(input.to, "to");
  const conds: SQL[] = [sql`1 = 1`];
  for (const t of terms) {
    const p = like(t);
    // Omi の要約(#813)も、時刻の重なる会話の中身として探す。幅は spanOf と同じ(SQLite の strftime で同じ形の時刻にする)
    conds.push(sql`(c.title LIKE ${p} ESCAPE '\\' OR c.summary LIKE ${p} ESCAPE '\\'
      OR EXISTS (SELECT 1 FROM voice_segments s WHERE s.conversation_id = c.id AND s.text LIKE ${p} ESCAPE '\\')
      OR EXISTS (SELECT 1 FROM voice_omi_summaries o WHERE (o.title LIKE ${p} ESCAPE '\\' OR o.overview LIKE ${p} ESCAPE '\\')
        AND o.started_at <= strftime('%Y-%m-%dT%H:%M:%fZ', c.last_at, ${`+${OMI_MARGIN_SEC} seconds`})
        AND o.finished_at >= strftime('%Y-%m-%dT%H:%M:%fZ', c.started_at, ${`-${OMI_MARGIN_SEC} seconds`})))`);
  }
  if (from) conds.push(sql`c.started_at >= ${dayStart(from)}`);
  if (to) conds.push(sql`c.started_at < ${dayStart(addDays(to, 1))}`);
  if (input.kept === true) conds.push(sql`c.keep = 1`);
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
  const rows = getVoiceDb().all<ConvRow>(sql`SELECT c.* FROM voice_conversations c WHERE ${sql.join(conds, sql` AND `)} ORDER BY c.id DESC LIMIT ${limit}`);
  if (terms.length === 0) return rows.map((r) => toConversation(r, false));
  return rows.map((r) => {
    const full = toConversation(r, true);
    const { segments: _segments, ...rest } = full;
    return { ...rest, hits: hitsOf(full, terms) };
  });
}

// ---- まとめ(#398 の E) ----

interface DigestRow {
  id: number;
  kind: DigestKind;
  period_start: string;
  period_end: string;
  text: string;
  created_by: string;
  created_at: string;
}

const toDigest = (r: DigestRow): VoiceDigest => ({
  id: r.id,
  kind: r.kind,
  periodStart: r.period_start,
  periodEnd: r.period_end,
  text: r.text,
  createdBy: r.created_by,
  createdAt: r.created_at,
});

/** まとめの期間。week は月曜から日曜 */
function periodOf(kind: unknown, start: unknown): { kind: DigestKind; start: string; end: string } {
  if (kind !== "day" && kind !== "week") throw new ValidationError("kind は day か week で送ってください");
  const s = day(start, "period_start");
  if (!s) throw new ValidationError("period_start を書いてください");
  if (kind === "week" && new Date(`${s}T00:00:00Z`).getUTCDay() !== 1) throw new ValidationError("1週の振り返りは、月曜の日付から始めてください");
  return { kind, start: s, end: kind === "day" ? s : addDays(s, 6) };
}

/**
 * まとめを書く材料。期間に始まった会話の題名・要約・起票の数(全文は付けない。要る時は voice_get で読む)。
 * week なら、その週の1日のまとめも付ける。もう書いたまとめがあれば existing に入る
 */
export function digestContext(kind: unknown, start: unknown, now = new Date()) {
  const p = periodOf(kind, start);
  const conversations = searchConversations({ from: p.start, to: p.end, limit: 200 }, now).map((c) => ({
    id: c.id,
    state: c.state,
    startedAt: c.startedAt,
    lastAt: c.lastAt,
    chars: c.chars,
    title: c.title,
    summary: c.summary,
    tasks: c.taskIds.length,
    notes: c.noteIds.length,
  }));
  const days =
    p.kind === "week"
      ? getVoiceDb()
          .all<DigestRow>(sql`SELECT * FROM voice_digests WHERE kind = 'day' AND period_start >= ${p.start} AND period_start <= ${p.end} ORDER BY period_start`)
          .map(toDigest)
      : [];
  const existing = getVoiceDb().get<DigestRow>(sql`SELECT * FROM voice_digests WHERE kind = ${p.kind} AND period_start = ${p.start}`);
  return { kind: p.kind, periodStart: p.start, periodEnd: p.end, conversations: conversations.reverse(), dayDigests: days, existing: existing ? toDigest(existing) : null };
}

/** まとめを残す。同じ期間のまとめは書き直す */
export function addDigest(input: { kind?: unknown; period_start?: unknown; text?: unknown }, actor: string, now = new Date()): VoiceDigest {
  const p = periodOf(input.kind, input.period_start);
  const body = text(input.text, "まとめ", MAX_LEN.digest);
  getVoiceDb().run(sql`INSERT INTO voice_digests (kind, period_start, period_end, text, created_by, created_at)
    VALUES (${p.kind}, ${p.start}, ${p.end}, ${body}, ${actor}, ${now.toISOString()})
    ON CONFLICT(kind, period_start) DO UPDATE SET text = excluded.text, created_by = excluded.created_by, created_at = excluded.created_at, period_end = excluded.period_end`);
  return toDigest(getVoiceDb().get<DigestRow>(sql`SELECT * FROM voice_digests WHERE kind = ${p.kind} AND period_start = ${p.start}`)!);
}

/** 新しい期間から。人間の画面に出す */
export function listDigests(limit = 14): VoiceDigest[] {
  return getVoiceDb()
    .all<DigestRow>(sql`SELECT * FROM voice_digests ORDER BY period_start DESC, kind DESC LIMIT ${Math.min(Math.max(limit, 1), 60)}`)
    .map(toDigest);
}

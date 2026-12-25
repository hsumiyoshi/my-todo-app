import crypto from "node:crypto";
import Database from "better-sqlite3";
import { sql, type SQL } from "drizzle-orm";
import { safeEqual } from "../auth";
import { ValidationError } from "../tasks";
import { getVoiceDb } from "./db";
import { voiceTooOld } from "./access";
import { forHuman, noTaskProblem } from "./noTask";
import { parseOmiConversation, storeOmiConversation, type StoreResult } from "./omiConversation";
import {
  DIGEST_LABELS,
  DRAFT_WAIT_SEC,
  GAP_SEC,
  MAX_LEN,
  type DigestKind,
  type OmiSummary,
  type VoiceConversation,
  type VoiceDigest,
  type VoiceHit,
  type VoiceSegment,
  type VoiceStage,
  type VoiceState,
} from "./model";

export * from "./model";

/**
 * 聞き取り(#398): Omi アプリが話すそばから送る文字起こし(webhook)を受け、会話ごとにまとめて残す。
 * 聞き取りAIが、区切れた会話を読んで要約し、やることを my-todo に起票する
 * #1131 から、Omi の会話(会話の終わりに届く丸ごと)を1件の単位にした。話すそばの文字起こしは、Omi の会話が届くまでの下書き
 * (lib/voice/omiConversation.ts)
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
  omi_id: string | null;
  source: "live" | "omi";
  merged_into: number | null;
  omi_text: number;
  created_at: string | null;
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

/** 下書きを、Omi の会話が届かないまま聞き取りAIに回すまでの秒。E2E は VOICE_DRAFT_WAIT_SEC で縮める */
export function draftWaitSec(): number {
  const raw = process.env.VOICE_DRAFT_WAIT_SEC;
  const v = Number(raw);
  return raw && Number.isFinite(v) && v >= 0 ? v : DRAFT_WAIT_SEC;
}

/** 画面と聞き取りAIに見せる段階(#1131)。state より細かい */
export function stageOf(r: Pick<ConvRow, "state" | "chars" | "source" | "last_at">, now: Date): VoiceStage {
  if (r.state === "merged") return "merged";
  if (r.state === "processed") return "processed";
  if (r.state === "open") return "live";
  if (r.chars === 0) return "noText";
  if (r.source === "live" && Date.parse(r.last_at) > now.getTime() - draftWaitSec() * 1000) return "waitingOmi";
  return "pending";
}

function omiOf(omiId: string | null): OmiSummary[] {
  if (!omiId) return [];
  const o = getVoiceDb().get<OmiRow>(sql`SELECT * FROM voice_omi_summaries WHERE omi_id = ${omiId}`);
  return o ? [toOmi(o)] : [];
}

function toConversation(r: ConvRow, withSegments: boolean, now = new Date()): VoiceConversation {
  const segs = segmentsOf(r.id);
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
    source: r.source,
    omiId: r.omi_id,
    omiText: r.omi_text === 1,
    stage: stageOf(r, now),
    mergedInto: r.merged_into,
    omi: omiOf(r.omi_id),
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
      tx.run(sql`INSERT INTO voice_conversations (state, started_at, last_at, created_at) VALUES ('open', ${at}, ${at}, ${at})`);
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

// ---- Omi の会話(#813・#1131) ----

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

/** 即時送信の { segments } ではなく、会話ができた時の送り(Memory Creation Webhook)か。同じ送り先で受けるので、形で見分ける */
export function isOmiConversation(body: unknown): boolean {
  return isObj(body) && ("structured" in body || "transcript_segments" in body);
}

/**
 * Omi が会話の終わりに送る、会話の丸ごと({ id, started_at, finished_at, transcript_segments, structured, discarded, ... })を受ける。
 * 全文・録った時刻・Omi の要約を、Omi の会話の1件として残す(#1131。前の作りの #813 は、全文を捨てて要約だけ残していた)。
 * 同じ id の会話は書き直す。Omi が捨てた会話(discarded)は消す。人間が消した会話は作り直さない
 */
export function receiveOmiConversation(body: unknown, now = new Date()): StoreResult {
  if (!isOmiConversation(body)) throw new ValidationError("Omi の会話(structured)ではありません");
  const c = parseOmiConversation(body, now);
  if ("error" in c) throw new ValidationError(c.error);
  return getVoiceDb().transaction((tx) => storeOmiConversation(tx, c, now));
}

// ---- 読む ----

/** 画面に出さない会話(Omi の会話に取り込んだ下書き) */
const VISIBLE = sql`state != 'merged'`;

/** 録った時刻の新しい会話から。人間の画面の一覧(#1131: 本体に録りためて後で届いた会話も、録った日に並ぶ) */
export function listConversations(limit = 50, now = new Date()): VoiceConversation[] {
  closeIdle(now);
  return getVoiceDb()
    .all<ConvRow>(sql`SELECT * FROM voice_conversations WHERE ${VISIBLE} ORDER BY started_at DESC, id DESC LIMIT ${Math.min(Math.max(limit, 1), 200)}`)
    .map((r) => toConversation(r, false, now));
}

/** 会話1件(全文つき)。Omi の会話に取り込んだ下書きも返す(mergedInto で取り込んだ先が分かる。前に配ったリンクのため) */
export function getConversation(id: number, now = new Date()): VoiceConversation | null {
  closeIdle(now);
  const r = getVoiceDb().get<ConvRow>(sql`SELECT * FROM voice_conversations WHERE id = ${id}`);
  return r ? toConversation(r, true, now) : null;
}

/**
 * 聞き取りAIに回す会話の条件(#1131)。区切れて、文があり、まだ要約していない。
 * Omi の会話はすぐ回す。下書きは、Omi の会話が届かないまま draftWaitSec() たった物だけ(届けば取り込まれる)
 */
function pendingWhere(now: Date) {
  const cut = new Date(now.getTime() - draftWaitSec() * 1000).toISOString();
  return sql`state = 'closed' AND chars > 0 AND (source = 'omi' OR last_at <= ${cut})`;
}

/** 要約を待つ会話(届いた順)。聞き取りAIが読む */
export function pendingConversations(limit = 5, now = new Date()): VoiceConversation[] {
  closeIdle(now);
  return getVoiceDb()
    .all<ConvRow>(sql`SELECT * FROM voice_conversations WHERE ${pendingWhere(now)} ORDER BY id LIMIT ${Math.min(Math.max(limit, 1), 20)}`)
    .map((r) => toConversation(r, true, now));
}

export function pendingCount(now = new Date()): number {
  closeIdle(now);
  return getVoiceDb().get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM voice_conversations WHERE ${pendingWhere(now)}`)!.n;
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
  if (r.state === "merged") throw new ValidationError(`この下書きは、Omi の会話(id ${r.merged_into})に取り込みました。そちらを要約してください`);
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
 * 会話を消す(全文ごと)。人間の画面だけ。Omi の要約も消す(要約も会話の中身。#813)。
 * Omi の会話は、消した印を残す(#1131。Omi が送り直しても、開発者API で読んでも、作り直さない)。
 * 下書き(話すそばの文字起こし)には Omi の id が無いので、時刻の幅を残す(33回目)。
 * 同じ時刻の Omi の会話が後で届いても、作らない(lib/voice/omiConversation.ts の isDeletedOmi)。
 * 印が無いと、消した話が Omi の会話の全文ごと戻り、聞き取りAIにも回った。
 * 取り込んだ下書き(文の無い殻)も一緒に消す
 */
export function deleteConversation(id: number, now = new Date()): boolean {
  const db = getVoiceDb();
  return db.transaction((tx) => {
    const r = tx.get<ConvRow>(sql`SELECT * FROM voice_conversations WHERE id = ${id}`);
    if (!r) return false;
    if (r.omi_id) {
      tx.run(sql`DELETE FROM voice_omi_summaries WHERE omi_id = ${r.omi_id}`);
      tx.run(sql`INSERT INTO voice_omi_deleted (omi_id, deleted_at) VALUES (${r.omi_id}, ${now.toISOString()}) ON CONFLICT(omi_id) DO NOTHING`);
    } else {
      tx.run(sql`INSERT INTO voice_deleted_spans (started_at, last_at, deleted_at) VALUES (${r.started_at}, ${r.last_at}, ${now.toISOString()})`);
    }
    tx.run(sql`DELETE FROM voice_segments WHERE conversation_id IN (SELECT id FROM voice_conversations WHERE id = ${id} OR merged_into = ${id})`);
    tx.run(sql`DELETE FROM voice_conversations WHERE merged_into = ${id}`);
    return tx.run(sql`DELETE FROM voice_conversations WHERE id = ${id}`).changes > 0;
  });
}

// ---- 残す(#398 の F) ----

/** 人間が「残す」にした会話は、毎日のバックアップに入る */
export function setKeep(id: number, keep: boolean): VoiceConversation | null {
  const r = getVoiceDb().run(sql`UPDATE voice_conversations SET keep = ${keep ? 1 : 0} WHERE id = ${id} AND ${VISIBLE}`);
  return r.changes > 0 ? getConversation(id) : null;
}

/**
 * バックアップの写し(タスクの台帳を VACUUM INTO した使い捨てのファイル)に、残す会話だけを足す。
 * 動いている todo.db には足さない。足した会話の数を返す
 */
export function copyKeptInto(file: string): number {
  const db = getVoiceDb();
  const convs = db.all<ConvRow>(sql`SELECT * FROM voice_conversations WHERE keep = 1 AND ${VISIBLE} ORDER BY id`);
  const out = new Database(file);
  try {
    out.exec(`
      CREATE TABLE IF NOT EXISTS voice_kept_conversations (id INTEGER PRIMARY KEY, started_at TEXT, last_at TEXT, title TEXT, summary TEXT, task_ids TEXT, note_ids TEXT);
      CREATE TABLE IF NOT EXISTS voice_kept_segments (id INTEGER PRIMARY KEY, conversation_id INTEGER, text TEXT, speaker TEXT, is_user INTEGER, start_sec REAL, end_sec REAL);
      CREATE TABLE IF NOT EXISTS voice_kept_omi (id INTEGER PRIMARY KEY, started_at TEXT, finished_at TEXT, title TEXT, overview TEXT, emoji TEXT, category TEXT, action_items TEXT, events TEXT, apps TEXT);
    `);
    // 残す会話の Omi の要約も入れる(#813。#1131 から、会話1件に要約は1つ)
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
        const o = c.omi_id ? db.get<OmiRow>(sql`SELECT * FROM voice_omi_summaries WHERE omi_id = ${c.omi_id}`) : undefined;
        if (o) addOmi.run(o.id, o.started_at, o.finished_at, o.title, o.overview, o.emoji, o.category, o.action_items, o.events, o.apps);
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
  // 題名と要約は、Omi の物と聞き取りAIの物の両方を見る(#1131。画面は Omi の物を先に出す)
  const o = c.omi[0];
  const title = first(o?.title ?? null) ?? first(c.title);
  if (title) hits.push({ field: "title", snippet: title });
  const summary = first(o?.overview ?? null) ?? first(c.summary);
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
  /** 読むだけのAI(#1422)が読める最初の日(日本時間)。これより前に録った会話は出さない */
  since?: string;
}

/**
 * 会話を探す。q は空白で区切った言葉が全部入る物(題名・要約・全文のどこか)。from〜to は日本時間の日付(両端を含む)。
 * kept=true なら「残す」にした会話だけ。録った時刻の新しい順。Omi の会話に取り込んだ下書きは出さない。
 * since があれば、その日より前に録った会話は出さない(読むだけのAI。#1422)
 */
export function searchConversations(input: SearchInput, now = new Date()): VoiceConversation[] {
  closeIdle(now);
  const q = typeof input.q === "string" ? input.q.trim().slice(0, 100) : "";
  const terms = q ? q.split(/\s+/).slice(0, 5) : [];
  const from = day(input.from, "from");
  const to = day(input.to, "to");
  const conds: SQL[] = [sql`c.state != 'merged'`];
  for (const t of terms) {
    const p = like(t);
    // Omi の要約(#813)も、その会話の中身として探す(#1131 から、会話1件に要約は1つ)
    conds.push(sql`(c.title LIKE ${p} ESCAPE '\\' OR c.summary LIKE ${p} ESCAPE '\\'
      OR EXISTS (SELECT 1 FROM voice_segments s WHERE s.conversation_id = c.id AND s.text LIKE ${p} ESCAPE '\\')
      OR EXISTS (SELECT 1 FROM voice_omi_summaries o WHERE o.omi_id = c.omi_id AND (o.title LIKE ${p} ESCAPE '\\' OR o.overview LIKE ${p} ESCAPE '\\')))`);
  }
  if (from) conds.push(sql`c.started_at >= ${dayStart(from)}`);
  if (to) conds.push(sql`c.started_at < ${dayStart(addDays(to, 1))}`);
  if (input.kept === true) conds.push(sql`c.keep = 1`);
  if (input.since) conds.push(sql`c.started_at >= ${dayStart(input.since)}`);
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
  const rows = getVoiceDb().all<ConvRow>(
    sql`SELECT c.* FROM voice_conversations c WHERE ${sql.join(conds, sql` AND `)} ORDER BY c.started_at DESC, c.id DESC LIMIT ${limit}`
  );
  if (terms.length === 0) return rows.map((r) => toConversation(r, false, now));
  return rows.map((r) => {
    const full = toConversation(r, true, now);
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
  if (kind !== "day" && kind !== "week" && kind !== "share") throw new ValidationError("kind は day・week・share のどれかで送ってください");
  const s = day(start, "period_start");
  if (!s) throw new ValidationError("period_start を書いてください");
  if (kind !== "day" && new Date(`${s}T00:00:00Z`).getUTCDay() !== 1) throw new ValidationError(`${DIGEST_LABELS[kind]}は、月曜の日付から始めてください`);
  return { kind, start: s, end: kind === "day" ? s : addDays(s, 6) };
}

/**
 * 記録庫に渡す週の要点(#1203)は、どの AI も読む。金額と長い番号(電話・口座など)は、機械でも断る。
 * 人の名前は機械では見分けられないので、聞き取りAIの書き方の決まりで守る(人間が案 C を選んだ時に了承した)
 */
export function shareProblem(text: string): string | null {
  const t = text.normalize("NFKC");
  if (/[0-9][0-9,.]*\s*(円|万円|億円|ドル|USD|JPY|EUR)|[$¥€]\s*[0-9]/i.test(t)) return "金額";
  if (/[0-9]{7,}|[0-9]{2,4}-[0-9]{2,4}-[0-9]{3,4}/.test(t)) return "番号";
  return null;
}

/**
 * まとめを書く材料。期間に始まった会話の題名・要約・起票の数(全文は付けない。要る時は voice_get で読む)。
 * week なら、その週の1日のまとめも付ける。もう書いたまとめがあれば existing に入る。
 * since があれば、期間がその日から始まる物だけを読める(読むだけのAI。#1422)
 */
export function digestContext(kind: unknown, start: unknown, now = new Date(), since?: string) {
  const p = periodOf(kind, start);
  if (since && p.start < since) throw new ValidationError(voiceTooOld(since));
  const conversations = searchConversations({ from: p.start, to: p.end, limit: 200 }, now).map((c) => ({
    id: c.id,
    state: c.state,
    startedAt: c.startedAt,
    lastAt: c.lastAt,
    chars: c.chars,
    title: c.title,
    summary: c.summary,
    // Omi の題名と要約(#1131)。聞き取りAIが要約していない会話(前の作りの「Omi の要約だけ」)の手がかり
    omiTitle: c.omi[0]?.title ?? null,
    omiOverview: c.omi[0]?.overview ?? null,
    tasks: c.taskIds.length,
    notes: c.noteIds.length,
  }));
  // 週の振り返りと記録庫に渡す週の要点は、その週の1日のまとめも材料にする
  const days =
    p.kind !== "day"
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
  const body = text(input.text, "まとめ", p.kind === "share" ? MAX_LEN.share : MAX_LEN.digest);
  const problem = p.kind === "share" ? shareProblem(body) : null;
  if (problem) throw new ValidationError(`${DIGEST_LABELS.share}は、どの AI も読みます。${problem}を書かずに、書き直してください`);
  // 1日のまとめは、まだタスクになっていない物の行に印を付ける(#1716)。無ければ断り、書き直し方を返す
  const unmarked = p.kind === "day" ? noTaskProblem(body) : null;
  if (unmarked) throw new ValidationError(unmarked);
  getVoiceDb().run(sql`INSERT INTO voice_digests (kind, period_start, period_end, text, created_by, created_at)
    VALUES (${p.kind}, ${p.start}, ${p.end}, ${body}, ${actor}, ${now.toISOString()})
    ON CONFLICT(kind, period_start) DO UPDATE SET text = excluded.text, created_by = excluded.created_by, created_at = excluded.created_at, period_end = excluded.period_end`);
  return toDigest(getVoiceDb().get<DigestRow>(sql`SELECT * FROM voice_digests WHERE kind = ${p.kind} AND period_start = ${p.start}`)!);
}

/** その日の「1日のまとめ」の、人間に見せる文。無ければ null(ホームの「きのうの会話」。#1215) */
export function dayDigestOf(day: string): string | null {
  const row = getVoiceDb().get<{ text: string } | undefined>(sql`SELECT text FROM voice_digests WHERE kind = 'day' AND period_start = ${day}`);
  return row ? forHuman(row.text) : null;
}

/** 新しい期間から。人間の聞き取りの画面に出す(「行は無し」の1行は除く)。記録庫に渡す週の要点は、記録庫の週の集計に出すので入れない(#1203) */
export function listDigests(limit = 14): VoiceDigest[] {
  return getVoiceDb()
    .all<DigestRow>(sql`SELECT * FROM voice_digests WHERE kind != 'share' ORDER BY period_start DESC, kind DESC LIMIT ${Math.min(Math.max(limit, 1), 60)}`)
    .map(toDigest)
    .map((d) => ({ ...d, text: forHuman(d.text) }));
}

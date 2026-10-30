import crypto from "node:crypto";
import { sql } from "drizzle-orm";
import { safeEqual } from "../auth";
import { ValidationError } from "../tasks";
import { getVoiceDb } from "./db";
import { GAP_SEC, MAX_LEN, type VoiceConversation, type VoiceSegment, type VoiceState } from "./model";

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

function toConversation(r: ConvRow, withSegments: boolean): VoiceConversation {
  const segs = segmentsOf(r.id);
  let taskIds: string[] = [];
  try {
    const a = r.task_ids ? JSON.parse(r.task_ids) : [];
    taskIds = Array.isArray(a) ? a.filter((x): x is string => typeof x === "string") : [];
  } catch {}
  return {
    id: r.id,
    state: r.state,
    startedAt: r.started_at,
    lastAt: r.last_at,
    chars: r.chars,
    title: r.title,
    summary: r.summary,
    taskIds,
    processedBy: r.processed_by,
    processedAt: r.processed_at,
    preview: segs.map((s) => s.text).join(" ").slice(0, 80),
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

/** 聞き取りAIが、区切れた会話の題名・要約・起票したタスクを残す */
export function markProcessed(id: number, input: { title?: unknown; summary?: unknown; task_ids?: unknown }, actor: string, now = new Date()): VoiceConversation {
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
  db.run(sql`UPDATE voice_conversations SET state = 'processed', title = ${title}, summary = ${summary}, task_ids = ${JSON.stringify(ids)},
    processed_by = ${actor}, processed_at = ${now.toISOString()} WHERE id = ${id}`);
  return getConversation(id, now)!;
}

/** 会話を消す(全文ごと)。人間の画面だけ */
export function deleteConversation(id: number): boolean {
  const db = getVoiceDb();
  return db.transaction((tx) => {
    tx.run(sql`DELETE FROM voice_segments WHERE conversation_id = ${id}`);
    return tx.run(sql`DELETE FROM voice_conversations WHERE id = ${id}`).changes > 0;
  });
}

import { sql } from "drizzle-orm";
import type { VoiceDb } from "./db";
import { MAX_LEN, OMI_LIMITS } from "./model";

/**
 * Omi の会話1つを、聞き取りの1件にする(#1131)。
 *
 * Omi は会話の終わりに、会話の丸ごと(全文・録った時刻・要約)を送る(Memory Creation Webhook)。
 * 開発者API(lib/voice/omiApi.ts)で読んだ会話も、同じ形にして、ここで残す。
 * 本体に録りためて後で送った会話は、話すそばの文字起こし(即時送信)に乗らないので、ここが唯一の入り口になる。
 *
 * 話すそばの文字起こしで作った会話は「下書き」(source = 'live')。Omi の会話が届いたら、その時刻の幅の文を取り込む:
 * - Omi の全文がある時: 下書きの文は同じ話の写しなので消す
 * - Omi の全文が無い時(前の作りで残した要約など): 下書きの文を Omi の会話へ移す
 * 文が残らなくなった下書きは merged(画面に出さない)にし、取り込んだ先を merged_into に残す。
 * 下書きの大半を取り込んだ時は、聞き取りAIの要約・起票したタスク・日付の注記も引き継ぐ(同じ話を2回要約しないため)
 *
 * このファイルは voice.db の初めの直し(migrateLegacyOmi)からも呼ぶので、タスクの台帳(lib/tasks)を読み込まない
 */

type Tx = Pick<VoiceDb, "run" | "get" | "all">;

/**
 * 下書きの文を取り込む時刻の幅(秒)。下書きの文の時刻は、届いた時刻(話してから数秒あと)。
 * 前は短く(前の会話の終わりを取らない)、後ろは長く(遅れて届いた文も取る)。Omi の区切り(無音の長さ)より短くする
 */
export const ABSORB_BEFORE_SEC = 15;
export const ABSORB_AFTER_SEC = 60;
/** 下書きの文のうち、これ以上を取り込んだら、要約とタスクを引き継ぐ(端の1文だけで引き継がない) */
export const INHERIT_SHARE = 0.5;

/** Omi の全文の1文の上限・1つの会話の文の数の上限(2時間の会話でも収まる大きさ) */
const MAX_TEXT = 5000;
const MAX_OMI_SEGMENTS = 5000;

export interface OmiSegmentIn {
  text: string;
  speaker: string | null;
  isUser: boolean;
  /** 会話の始まりからの秒 */
  start: number | null;
  end: number | null;
}

export interface OmiSummaryIn {
  title: string | null;
  overview: string | null;
  emoji: string | null;
  category: string | null;
  actionItems: { description: string; completed: boolean }[];
  events: { title: string; start: string | null; duration: number | null; description: string | null }[];
  apps: { app: string | null; content: string }[];
}

export interface OmiConversationIn {
  omiId: string;
  startedAt: string;
  finishedAt: string;
  discarded: boolean;
  /** 全文。送りに無ければ空 */
  segments: OmiSegmentIn[];
  /** Omi の要約。料金の枠を使い切ると後回しになり、無い事がある(processing_deferred) */
  summary: OmiSummaryIn | null;
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const iso = (v: unknown): string | null => {
  if (typeof v !== "string" || !v) return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};
const arr = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);
const shift = (at: string, sec: number) => new Date(Date.parse(at) + sec * 1000).toISOString();

/** 話し手の名前。送り(speaker_name・speaker・speakerId)と開発者API(speaker_name・speaker_id)で書き方が違う */
function speakerOf(x: Record<string, unknown>): string | null {
  const name = str(x.speaker_name, 40) ?? str(x.speaker, 40);
  if (name) return name;
  const n = num(x.speaker_id) ?? num(x.speakerId);
  return n === null ? null : `SPEAKER_${String(n).padStart(2, "0")}`;
}

/**
 * Omi の会話(送りの本文か、開発者API の1件)を読む。読めなければ、理由を返す。
 * 本人の声は、文の is_user か、開発者API の participants(話し手の番号ごとの is_user)で見分ける
 */
export function parseOmiConversation(body: unknown, now: Date): OmiConversationIn | { error: string } {
  if (!isObj(body)) return { error: "Omi の会話ではありません" };
  const omiId = str(body.id, 100);
  if (!omiId) return { error: "会話の id がありません" };
  const a = iso(body.started_at) ?? iso(body.created_at) ?? now.toISOString();
  const z = iso(body.finished_at) ?? a;
  const [startedAt, finishedAt] = a <= z ? [a, z] : [z, a];

  const userSpeakers = new Set(
    arr(body.participants, 50)
      .filter(isObj)
      .filter((p) => p.is_user === true)
      .map((p) => num(p.speaker_id))
      .filter((n): n is number => n !== null)
  );
  const segments = arr(body.transcript_segments, MAX_OMI_SEGMENTS)
    .filter(isObj)
    .filter((x) => typeof x.text === "string" && x.text.trim() !== "")
    .map((x) => {
      const sid = num(x.speaker_id) ?? num(x.speakerId);
      return {
        text: (x.text as string).trim().slice(0, MAX_TEXT),
        speaker: speakerOf(x),
        isUser: x.is_user === true || (sid !== null && userSpeakers.has(sid)),
        start: num(x.start),
        end: num(x.end),
      };
    });

  const s = isObj(body.structured) ? body.structured : {};
  const actionItems = arr(s.action_items, OMI_LIMITS.items)
    .map((x) => (typeof x === "string" ? { description: x } : isObj(x) ? x : {}))
    .map((x) => ({ description: str(x.description, OMI_LIMITS.item), completed: x.completed === true }))
    .filter((x): x is OmiSummaryIn["actionItems"][number] => !!x.description);
  const events = arr(s.events, OMI_LIMITS.events)
    .filter(isObj)
    .map((x) => ({ title: str(x.title, OMI_LIMITS.item), start: iso(x.start), duration: num(x.duration), description: str(x.description, OMI_LIMITS.item) }))
    .filter((x): x is OmiSummaryIn["events"][number] => !!x.title);
  // 見本は apps_response。Omi の中では apps_results とも書くので、両方を読む
  const apps = [...arr(body.apps_response, OMI_LIMITS.apps), ...arr(body.apps_results, OMI_LIMITS.apps)]
    .map((x) => (typeof x === "string" ? { content: x } : isObj(x) ? x : {}))
    .map((x) => ({ app: str(x.app_id ?? x.app, 100), content: str(x.content, OMI_LIMITS.app) }))
    .filter((x): x is OmiSummaryIn["apps"][number] => !!x.content)
    .slice(0, OMI_LIMITS.apps);
  const summary: OmiSummaryIn = {
    title: str(s.title, OMI_LIMITS.title),
    overview: str(s.overview, OMI_LIMITS.overview),
    emoji: str(s.emoji, OMI_LIMITS.emoji),
    category: str(s.category, OMI_LIMITS.category),
    actionItems,
    events,
    apps,
  };
  const hasSummary = !!(summary.title || summary.overview || actionItems.length || events.length || apps.length);
  return { omiId, startedAt, finishedAt, discarded: body.discarded === true, segments, summary: hasSummary ? summary : null };
}

/**
 * 人間が消した Omi の会話か。消した会話は、送り直されても、開発者API で読んでも、作り直さない。
 * まだ聞き取りに無い会話は、人間が消した下書きと時刻が重なる時も、消した物とみなす(33回目)。
 * 重なりは、下書きを取り込む時と同じ幅(前15秒・後60秒)で見る。一部だけ重なる時も作らない(消した話が入っているため)。
 * 聞き取りに残っている会話は、隣の下書きを消しても、そのまま書き直す
 */
export function isDeletedOmi(tx: Tx, c: { omiId: string; startedAt: string; finishedAt: string }): boolean {
  if (tx.get(sql`SELECT 1 FROM voice_omi_deleted WHERE omi_id = ${c.omiId}`)) return true;
  if (tx.get(sql`SELECT 1 FROM voice_conversations WHERE omi_id = ${c.omiId}`)) return false;
  const from = shift(c.startedAt, -ABSORB_BEFORE_SEC);
  const to = shift(c.finishedAt, ABSORB_AFTER_SEC);
  return !!tx.get(sql`SELECT 1 FROM voice_deleted_spans WHERE started_at <= ${to} AND last_at >= ${from}`);
}

const ids = <T>(raw: string | null, keep: (x: unknown) => x is T): T[] => {
  try {
    const a = raw ? JSON.parse(raw) : [];
    return Array.isArray(a) ? a.filter(keep) : [];
  } catch {
    return [];
  }
};
const isStr = (x: unknown): x is string => typeof x === "string";
const isInt = (x: unknown): x is number => Number.isInteger(x);

interface RowLite {
  id: number;
  state: string;
  title: string | null;
  summary: string | null;
  task_ids: string | null;
  note_ids: string | null;
  keep: number;
  processed_by: string | null;
  processed_at: string | null;
  omi_text: number;
}

/**
 * 取り込んだ下書きの物を、Omi の会話へ引き継ぐ。
 * 残す印は、文を1つでも取り込めば引き継ぐ(残したかった話がバックアップから落ちないように)。
 * 聞き取りAIの要約・タスク・日付の注記は、下書きの大半(INHERIT_SHARE 以上)を取り込んだ時だけ引き継ぐ
 */
function inherit(tx: Tx, rowId: number, draft: RowLite, main: boolean) {
  const row = tx.get<RowLite>(sql`SELECT * FROM voice_conversations WHERE id = ${rowId}`)!;
  const keep = row.keep === 1 || draft.keep === 1 ? 1 : 0;
  if (!main) {
    tx.run(sql`UPDATE voice_conversations SET keep = ${keep} WHERE id = ${rowId}`);
    return;
  }
  const tasks = [...new Set([...ids(row.task_ids, isStr), ...ids(draft.task_ids, isStr)])];
  const notes = [...new Set([...ids(row.note_ids, isInt), ...ids(draft.note_ids, isInt)])];
  tx.run(sql`UPDATE voice_conversations SET keep = ${keep}, task_ids = ${JSON.stringify(tasks)}, note_ids = ${JSON.stringify(notes)} WHERE id = ${rowId}`);
  if (draft.state !== "processed") return;
  if (row.state !== "processed") {
    tx.run(sql`UPDATE voice_conversations SET state = 'processed', title = ${draft.title}, summary = ${draft.summary},
      processed_by = ${draft.processed_by}, processed_at = ${draft.processed_at} WHERE id = ${rowId}`);
  } else if (draft.summary && draft.summary !== row.summary) {
    const joined = [row.summary, draft.summary].filter(Boolean).join("\n\n").slice(0, MAX_LEN.summary);
    tx.run(sql`UPDATE voice_conversations SET summary = ${joined}, title = COALESCE(title, ${draft.title}) WHERE id = ${rowId}`);
  }
}

/** 会話の文字数を、残っている文から数え直す */
function recount(tx: Tx, id: number) {
  tx.run(sql`UPDATE voice_conversations SET chars = (SELECT COALESCE(SUM(LENGTH(text)), 0) FROM voice_segments WHERE conversation_id = ${id}) WHERE id = ${id}`);
}

/** 時刻の幅に届いた下書きの文を、Omi の会話 rowId に取り込む。全文が Omi にあれば消し、無ければ移す。取り込んだ下書きの、取り込む前の状態を返す */
function absorbDrafts(tx: Tx, rowId: number, startedAt: string, finishedAt: string, omiText: boolean): string[] {
  const from = shift(startedAt, -ABSORB_BEFORE_SEC);
  const to = shift(finishedAt, ABSORB_AFTER_SEC);
  const hits = tx.all<{ id: number; conversation_id: number; len: number }>(
    sql`SELECT s.id, s.conversation_id, LENGTH(s.text) AS len FROM voice_segments s JOIN voice_conversations v ON v.id = s.conversation_id
        WHERE v.source = 'live' AND v.state != 'merged' AND v.id != ${rowId} AND s.received_at >= ${from} AND s.received_at <= ${to}`
  );
  if (hits.length === 0) return [];
  const drafts = [...new Set(hits.map((h) => h.conversation_id))];
  const states: string[] = [];
  for (const draftId of drafts) {
    const draft = tx.get<RowLite & { chars: number }>(sql`SELECT * FROM voice_conversations WHERE id = ${draftId}`)!;
    states.push(draft.state);
    const mine = hits.filter((h) => h.conversation_id === draftId);
    const taken = mine.reduce((n, h) => n + h.len, 0);
    const total = tx.get<{ n: number }>(sql`SELECT COALESCE(SUM(LENGTH(text)), 0) AS n FROM voice_segments WHERE conversation_id = ${draftId}`)!.n;
    const segIds = mine.map((h) => h.id);
    if (omiText) tx.run(sql`DELETE FROM voice_segments WHERE id IN (${sql.join(segIds.map((x) => sql`${x}`), sql`, `)})`);
    else tx.run(sql`UPDATE voice_segments SET conversation_id = ${rowId} WHERE id IN (${sql.join(segIds.map((x) => sql`${x}`), sql`, `)})`);
    inherit(tx, rowId, draft, total === 0 || taken / total >= INHERIT_SHARE);
    const left = tx.get<{ n: number; first: string | null; last: string | null }>(
      sql`SELECT COUNT(*) AS n, MIN(received_at) AS first, MAX(received_at) AS last FROM voice_segments WHERE conversation_id = ${draftId}`
    )!;
    if (left.n === 0) {
      tx.run(sql`UPDATE voice_conversations SET state = 'merged', merged_into = ${rowId}, chars = 0, keep = 0 WHERE id = ${draftId}`);
    } else {
      tx.run(sql`UPDATE voice_conversations SET started_at = ${left.first}, last_at = ${left.last} WHERE id = ${draftId}`);
      recount(tx, draftId);
    }
  }
  if (!omiText) recount(tx, rowId);
  return states;
}

export interface StoreResult {
  stored: boolean;
  /** 聞き取りの会話の id */
  id: number | null;
  /** 残さなかった訳: 人間が消した会話・Omi が捨てた会話・中身の無い送り */
  reason?: "deleted" | "discarded" | "empty";
}

function upsertSummary(tx: Tx, c: OmiConversationIn, s: OmiSummaryIn, now: Date) {
  tx.run(sql`INSERT INTO voice_omi_summaries (omi_id, started_at, finished_at, title, overview, emoji, category, action_items, events, apps, received_at)
    VALUES (${c.omiId}, ${c.startedAt}, ${c.finishedAt}, ${s.title}, ${s.overview}, ${s.emoji}, ${s.category},
      ${JSON.stringify(s.actionItems)}, ${JSON.stringify(s.events)}, ${JSON.stringify(s.apps)}, ${now.toISOString()})
    ON CONFLICT(omi_id) DO UPDATE SET started_at = excluded.started_at, finished_at = excluded.finished_at, title = excluded.title,
      overview = excluded.overview, emoji = excluded.emoji, category = excluded.category, action_items = excluded.action_items,
      events = excluded.events, apps = excluded.apps, received_at = excluded.received_at`);
}

/**
 * Omi の会話を残す(同じ id は書き直す)。tx はトランザクションの中で渡す。
 * - 人間が消した会話は作り直さない
 * - Omi が捨てた会話(discarded)は、Omi の要約を消す。Omi の全文だけの会話で、聞き取りAIも人間も手を付けていなければ、会話ごと消す
 * - 全文があれば、前の全文と置き換える(Omi は作り直した会話を同じ id で送る)。要約が無い送り(後回し)では、前の要約を消さない
 * - 新しい会話は「要約待ち」(closed)。全文が届いた時に、聞き取りAIが読む(lib/voice/store.ts の pendingConversations)
 * legacy は、前の作りの要約から会話を作る時(migrateLegacyOmi)。下書きを取り込まなかった会話は、聞き取りAIに回さない
 */
export function storeOmiConversation(tx: Tx, c: OmiConversationIn, now: Date, opts: { legacy?: boolean } = {}): StoreResult {
  if (isDeletedOmi(tx, c)) return { stored: false, id: null, reason: "deleted" };
  const existing = tx.get<RowLite>(sql`SELECT * FROM voice_conversations WHERE omi_id = ${c.omiId}`);
  if (c.discarded) {
    tx.run(sql`DELETE FROM voice_omi_summaries WHERE omi_id = ${c.omiId}`);
    if (existing) {
      const untouched =
        existing.omi_text === 1 &&
        existing.state !== "processed" &&
        existing.keep !== 1 &&
        ids(existing.task_ids, isStr).length === 0 &&
        ids(existing.note_ids, isInt).length === 0 &&
        !tx.get(sql`SELECT 1 FROM voice_conversations WHERE merged_into = ${existing.id}`);
      if (untouched) {
        tx.run(sql`DELETE FROM voice_segments WHERE conversation_id = ${existing.id}`);
        tx.run(sql`DELETE FROM voice_conversations WHERE id = ${existing.id}`);
        return { stored: false, id: null, reason: "discarded" };
      }
    }
    return { stored: false, id: existing?.id ?? null, reason: "discarded" };
  }
  if (!existing && !opts.legacy && c.segments.length === 0 && !c.summary) return { stored: false, id: null, reason: "empty" };

  let id: number;
  if (existing) {
    id = existing.id;
    tx.run(sql`UPDATE voice_conversations SET started_at = ${c.startedAt}, last_at = ${c.finishedAt} WHERE id = ${id}`);
  } else {
    tx.run(sql`INSERT INTO voice_conversations (state, started_at, last_at, chars, source, omi_id, created_at)
      VALUES ('closed', ${c.startedAt}, ${c.finishedAt}, 0, 'omi', ${c.omiId}, ${now.toISOString()})`);
    id = tx.get<{ id: number }>(sql`SELECT last_insert_rowid() AS id`)!.id;
  }
  if (c.summary) upsertSummary(tx, c, c.summary, now);
  else tx.run(sql`UPDATE voice_omi_summaries SET started_at = ${c.startedAt}, finished_at = ${c.finishedAt} WHERE omi_id = ${c.omiId}`);

  let omiText = existing?.omi_text === 1;
  if (c.segments.length > 0) {
    tx.run(sql`DELETE FROM voice_segments WHERE conversation_id = ${id}`);
    const base = Date.parse(c.startedAt);
    for (const s of c.segments) {
      // 文の時刻は、会話の始まりからの秒で書いてある。読めなければ会話の始まり
      const at = s.start !== null && s.start >= 0 && s.start < 86_400 ? new Date(base + s.start * 1000).toISOString() : c.startedAt;
      tx.run(sql`INSERT INTO voice_segments (conversation_id, omi_id, text, speaker, is_user, start_sec, end_sec, received_at)
        VALUES (${id}, ${null}, ${s.text}, ${s.speaker}, ${s.isUser ? 1 : 0}, ${s.start}, ${s.end}, ${at})`);
    }
    tx.run(sql`UPDATE voice_conversations SET omi_text = 1 WHERE id = ${id}`);
    recount(tx, id);
    omiText = true;
  }
  const drafts = absorbDrafts(tx, id, c.startedAt, c.finishedAt, omiText);
  if (opts.legacy) {
    const row = tx.get<RowLite>(sql`SELECT * FROM voice_conversations WHERE id = ${id}`)!;
    // 前の作りの会話は、聞き取りAIがもう読んだか、読まない事にした物。要約待ちの下書きだけから出来た会話だけを、要約待ちに残す。
    // 「Omi の要約だけ」だった会話と、要約済みの下書きの端を取り込んだ会話は、聞き取りAIに回さない(古い会話からタスクを起こさない)
    const onlyPending = drafts.length > 0 && drafts.every((st) => st !== "processed");
    if (row.state !== "processed" && !onlyPending)
      tx.run(sql`UPDATE voice_conversations SET state = 'processed', processed_by = 'system:omi-only', processed_at = ${now.toISOString()} WHERE id = ${id}`);
  }
  return { stored: true, id };
}

const MIGRATED = "migrated_1131";

/**
 * 前の作り(#813)では、Omi の要約だけを voice_omi_summaries に残し、会話とは時刻の重なりで結んでいた。
 * その要約を、Omi の会話の1件に直す。重なる下書きの文は移す(全文は消さない)。voice.db を開いた時に1回だけ動く
 */
export function migrateLegacyOmi(db: VoiceDb, now = new Date()): number {
  if (db.get(sql`SELECT 1 FROM voice_meta WHERE key = ${MIGRATED}`)) return 0;
  return db.transaction((tx) => {
    const rows = tx.all<{ omi_id: string; started_at: string; finished_at: string; received_at: string }>(
      sql`SELECT omi_id, started_at, finished_at, received_at FROM voice_omi_summaries ORDER BY started_at, id`
    );
    let made = 0;
    for (const r of rows) {
      if (tx.get(sql`SELECT 1 FROM voice_conversations WHERE omi_id = ${r.omi_id}`)) continue;
      const res = storeOmiConversation(
        tx,
        { omiId: r.omi_id, startedAt: r.started_at, finishedAt: r.finished_at, discarded: false, segments: [], summary: null },
        new Date(r.received_at),
        { legacy: true }
      );
      if (res.stored) made++;
    }
    tx.run(sql`INSERT INTO voice_meta (key, value) VALUES (${MIGRATED}, ${now.toISOString()}) ON CONFLICT(key) DO NOTHING`);
    return made;
  });
}

import { sql } from "drizzle-orm";
import { ValidationError } from "../tasks";
import { getVoiceDb } from "./db";
import { isDeletedOmi, parseOmiConversation, storeOmiConversation } from "./omiConversation";
import { getConversation } from "./store";
import type { VoiceConversation } from "./model";

/**
 * Omi の開発者API(#1131 の B)。人間が Omi の Web の画面で作った「読むだけの鍵」で、Omi の会話を読む。
 * - 取りこぼしを埋める: 毎時、直近2日に Omi が作った会話を問い合わせ、届いていない会話と全文を取ってくる(syncOmi)
 * - 前の作りで「Omi の要約だけ」だった会話の全文も、少しずつ取ってくる
 * - 意味で探す: Omi の検索(要約と題名を意味で探す)を、画面から呼ぶ(searchOmi)
 * 鍵は voice.db の voice_meta に置き、画面にも AI にも返さない。鍵の文字を記録・エラーの文に入れない
 */

export const OMI_API_BASE_DEFAULT = "https://api.omi.me/v1/dev";
/** E2E は OMI_API_BASE で、手元の偽の Omi に向ける */
const base = () => (process.env.OMI_API_BASE || OMI_API_BASE_DEFAULT).replace(/\/+$/, "");

/** 1回の取り込みで全文を取る数。Omi の決まりは1時間に25回なので、手で探す分を残す */
export const TRANSCRIPT_BUDGET = 15;
/** 毎時の取り込みの間(分)。cron は毎時なので、少し短くする */
export const SYNC_EVERY_MIN = 50;
/** 画面の「今すぐ取り込む」を受ける間(分)。押し続けて Omi の回数の決まりに当たらないように */
export const MANUAL_EVERY_MIN = 10;
/** Omi が作った会話を見る範囲(時間)。本体に録りためた会話は、Omi に届いた時に作られる */
export const RECENT_HOURS = 48;
/** 取り込みが止まったと知らせるまでの時間(時間) */
export const STALE_HOURS = 6;
const LIST_LIMIT = 100;
const MAX_PAGES = 3;
const TIMEOUT_MS = 15_000;

const KEY = "omi_dev_key";
const KEY_AT = "omi_dev_key_at";
const STATUS = "omi_sync";

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
let fetchImpl: Fetch = (url, init) => fetch(url, init);
/** テストだけが使う。null で元に戻す */
export function setOmiFetchForTest(f: Fetch | null): void {
  fetchImpl = f ?? ((url, init) => fetch(url, init));
}

// ---- 鍵 ----

function meta(key: string): string | null {
  return getVoiceDb().get<{ value: string }>(sql`SELECT value FROM voice_meta WHERE key = ${key}`)?.value ?? null;
}
function setMeta(key: string, value: string | null) {
  if (value === null) getVoiceDb().run(sql`DELETE FROM voice_meta WHERE key = ${key}`);
  else getVoiceDb().run(sql`INSERT INTO voice_meta (key, value) VALUES (${key}, ${value}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
}

export interface OmiKeyInfo {
  set: boolean;
  /** 鍵を入れた時刻 */
  setAt: string | null;
}

export function omiKeyInfo(): OmiKeyInfo {
  return { set: meta(KEY) !== null, setAt: meta(KEY_AT) };
}

/**
 * 鍵を入れる(入れ直す)。開発者API の鍵は omi_dev_ で始まる。MCP の鍵(omi_mcp_)は開発者API で使えないので断る。
 * 入れ直したら、前の取り込みの記録を消す(新しい鍵ですぐ取り込めるように)
 */
export function setOmiKey(raw: unknown, now = new Date()): OmiKeyInfo {
  const k = typeof raw === "string" ? raw.trim() : "";
  if (!k) throw new ValidationError("鍵を貼ってください");
  if (k.startsWith("omi_mcp_")) throw new ValidationError("MCP の鍵です。開発者API の鍵(omi_dev_ で始まる物)を貼ってください");
  if (!/^omi_dev_[\x21-\x7e]{8,300}$/.test(k))
    throw new ValidationError("開発者API の鍵は omi_dev_ で始まります。Omi の Web の画面で作った鍵を、そのまま貼ってください");
  setMeta(KEY, k);
  setMeta(KEY_AT, now.toISOString());
  setMeta(STATUS, null);
  return omiKeyInfo();
}

/** 鍵を外す。取り込みと意味で探すが止まる */
export function clearOmiKey(): OmiKeyInfo {
  setMeta(KEY, null);
  setMeta(KEY_AT, null);
  setMeta(STATUS, null);
  return omiKeyInfo();
}

// ---- 取り込みの記録 ----

export interface OmiSyncStatus {
  lastRunAt: string | null;
  lastOkAt: string | null;
  /** 止まった訳(人間に見せる文。鍵の文字は入れない) */
  error: string | null;
  errorAt: string | null;
  /** Omi の回数の決まりに当たった時、この時刻まで休む */
  retryAfter: string | null;
  /** 前の回に、問い合わせた会話・全文を取った会話・前の会話の全文を埋めた数 */
  listed: number;
  fetched: number;
  backfilled: number;
}

const EMPTY: OmiSyncStatus = { lastRunAt: null, lastOkAt: null, error: null, errorAt: null, retryAfter: null, listed: 0, fetched: 0, backfilled: 0 };

export function omiSyncStatus(): OmiSyncStatus {
  try {
    const raw = meta(STATUS);
    return raw ? { ...EMPTY, ...(JSON.parse(raw) as Partial<OmiSyncStatus>) } : { ...EMPTY };
  } catch {
    return { ...EMPTY };
  }
}

function saveStatus(s: OmiSyncStatus) {
  setMeta(STATUS, JSON.stringify(s));
}

// ---- 呼ぶ ----

export class OmiApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public retryAfterSec?: number
  ) {
    super(message);
  }
}

async function call(path: string, key: string): Promise<{ body: unknown; headers: Headers }> {
  let res: Response;
  try {
    res = await fetchImpl(`${base()}${path}`, {
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new OmiApiError(0, "Omi につながりませんでした");
  }
  if (res.status === 401 || res.status === 403) throw new OmiApiError(res.status, "Omi が鍵を断りました。鍵を作り直して、入れ直してください");
  if (res.status === 404) throw new OmiApiError(404, "Omi に、その会話がありません");
  if (res.status === 429) {
    const ra = Number(res.headers.get("retry-after"));
    throw new OmiApiError(429, "Omi の回数の決まりに当たりました。しばらく休みます", Number.isFinite(ra) && ra > 0 ? Math.min(ra, 86_400) : 3600);
  }
  if (!res.ok) throw new OmiApiError(res.status, `Omi が答えませんでした(${res.status})`);
  try {
    return { body: await res.json(), headers: res.headers };
  } catch {
    throw new OmiApiError(res.status, "Omi の答えが読めませんでした");
  }
}

/** 回数の決まりに当たったら、取り込みも休む(検索と取り込みは、Omi の同じ回数に数えられる見込み) */
function noteRateLimit(e: unknown, now: Date) {
  if (e instanceof OmiApiError && e.status === 429) {
    saveStatus({ ...omiSyncStatus(), retryAfter: new Date(now.getTime() + (e.retryAfterSec ?? 3600) * 1000).toISOString() });
  }
}

// ---- 取り込む ----

export interface SyncResult {
  skipped?: "nokey" | "recent" | "ratelimited";
  error?: string;
  listed: number;
  fetched: number;
  backfilled: number;
}

const isoOffset = (d: Date) => d.toISOString().replace("Z", "+00:00");

/**
 * 1件の会話を、全文つきで読んで残す。Omi に無い(404)・全文が無い会話は、もう取りに行かない印を付ける(omi_text = -1)
 */
async function fetchOne(omiId: string, key: string, now: Date): Promise<void> {
  const db = getVoiceDb();
  const giveUp = () => db.run(sql`UPDATE voice_conversations SET omi_text = -1 WHERE omi_id = ${omiId} AND omi_text = 0`);
  let body: unknown;
  try {
    body = (await call(`/user/conversations/${encodeURIComponent(omiId)}?include_transcript=true`, key)).body;
  } catch (e) {
    if (e instanceof OmiApiError && e.status === 404) return void giveUp();
    throw e;
  }
  const c = parseOmiConversation(body, now);
  if ("error" in c) return void giveUp();
  db.transaction((tx) => storeOmiConversation(tx, c, now));
  if (c.segments.length === 0) giveUp();
}

/**
 * 取り込み(毎時の cron から。画面の「今すぐ取り込む」は manual)。
 * 1. 直近 RECENT_HOURS に Omi が作った会話を問い合わせる(要約は一覧で書き直す)
 * 2. こちらに全文の無い会話は、1件ずつ全文を取る(1回に TRANSCRIPT_BUDGET 件まで)
 * 3. 余った分で、前から全文の無い Omi の会話を埋める(全文が1文も無い物を先に、新しい順)
 * 失敗したら、訳を記録して止める(次の回にまたやる)。回数の決まりに当たったら、Omi が言う時刻まで休む
 */
export async function syncOmi(opts: { now?: Date; manual?: boolean } = {}): Promise<SyncResult> {
  const now = opts.now ?? new Date();
  const result: SyncResult = { listed: 0, fetched: 0, backfilled: 0 };
  const key = meta(KEY);
  if (!key) return { ...result, skipped: "nokey" };
  const st = omiSyncStatus();
  if (st.retryAfter && Date.parse(st.retryAfter) > now.getTime()) return { ...result, skipped: "ratelimited" };
  const every = (opts.manual ? MANUAL_EVERY_MIN : SYNC_EVERY_MIN) * 60_000;
  if (st.lastRunAt && now.getTime() - Date.parse(st.lastRunAt) < every) return { ...result, skipped: "recent" };
  saveStatus({ ...st, lastRunAt: now.toISOString() });

  const db = getVoiceDb();
  let budget = TRANSCRIPT_BUDGET;
  try {
    const since = isoOffset(new Date(now.getTime() - RECENT_HOURS * 3_600_000));
    const items: unknown[] = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const { body, headers } = await call(`/user/conversations?start_date=${encodeURIComponent(since)}&limit=${LIST_LIMIT}&offset=${page * LIST_LIMIT}`, key);
      const list = Array.isArray(body) ? body : [];
      items.push(...list);
      if (list.length < LIST_LIMIT || headers.get("x-omi-has-more") === "false") break;
    }
    result.listed = items.length;

    const needText: string[] = [];
    for (const item of items) {
      const c = parseOmiConversation(item, now);
      if ("error" in c || c.discarded || isDeletedOmi(db, c.omiId)) continue;
      const row = db.get<{ omi_text: number }>(sql`SELECT omi_text FROM voice_conversations WHERE omi_id = ${c.omiId}`);
      // 一覧の要約で書き直す(後回しだった要約が出来た時など)。一覧に全文は付けない(全文は1件ずつ取る)
      if (row || c.summary) db.transaction((tx) => storeOmiConversation(tx, { ...c, segments: [] }, now));
      if (!row || row.omi_text === 0) needText.push(c.omiId);
    }
    for (const id of needText) {
      if (budget <= 0) break;
      budget--;
      await fetchOne(id, key, now);
      result.fetched++;
    }
    if (budget > 0) {
      const older = db
        .all<{ omi_id: string }>(
          sql`SELECT omi_id FROM voice_conversations WHERE source = 'omi' AND omi_text = 0 AND state != 'merged' AND omi_id IS NOT NULL
              ORDER BY (chars = 0) DESC, started_at DESC LIMIT ${budget + needText.length}`
        )
        .map((r) => r.omi_id)
        .filter((id) => !needText.includes(id))
        .slice(0, budget);
      for (const id of older) {
        await fetchOne(id, key, now);
        result.backfilled++;
      }
    }
    saveStatus({ ...omiSyncStatus(), lastRunAt: now.toISOString(), lastOkAt: now.toISOString(), error: null, errorAt: null, retryAfter: null, ...count(result) });
    return result;
  } catch (e) {
    const message = e instanceof OmiApiError ? e.message : "取り込みの途中で止まりました";
    const retryAfter = e instanceof OmiApiError && e.status === 429 ? new Date(now.getTime() + (e.retryAfterSec ?? 3600) * 1000).toISOString() : null;
    saveStatus({ ...omiSyncStatus(), lastRunAt: now.toISOString(), error: message, errorAt: now.toISOString(), retryAfter, ...count(result) });
    return { ...result, error: message };
  }
}

const count = (r: SyncResult) => ({ listed: r.listed, fetched: r.fetched, backfilled: r.backfilled });

/**
 * 朝のまとめの通知に足す1行(#1131。案 B で「止まったら知らせます」と約束した)。
 * 鍵が入っていて、最後にうまくいってから STALE_HOURS 以上たち、止まった訳がある時だけ
 */
export function omiSyncStaleLine(now = new Date()): string | null {
  if (!omiKeyInfo().set) return null;
  const st = omiSyncStatus();
  if (!st.error) return null;
  const since = st.lastOkAt ?? omiKeyInfo().setAt;
  if (since && now.getTime() - Date.parse(since) < STALE_HOURS * 3_600_000) return null;
  return `🎙 Omi からの会話の取り込みが止まっています: ${st.error}(聞き取りの画面の設定で確かめてください)`;
}

// ---- 意味で探す ----

export interface OmiSearchResult {
  omiId: string;
  /** こちらにある会話(全文は付けない) */
  conversation: VoiceConversation | null;
  /** こちらにまだ無い会話(次の取り込みで届く)。Omi の題名と要約の頭だけ */
  remote: { startedAt: string; title: string | null; emoji: string | null; overview: string | null } | null;
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);

/**
 * Omi の検索で、意味の近い会話を探す(要約と題名が対象。全文の中の言葉は、画面の「言葉で探す」で探す)。
 * Omi の並び順のまま返す。人間が消した会話は出さない
 */
export async function searchOmi(q: unknown, now = new Date()): Promise<{ results: OmiSearchResult[]; message: string | null }> {
  const key = meta(KEY);
  if (!key) throw new ValidationError("Omi の開発者API の鍵が入っていません。聞き取りの画面の設定で入れてください");
  const query = typeof q === "string" ? q.trim().slice(0, 200) : "";
  if (!query) throw new ValidationError("探す言葉を書いてください");
  let body: unknown;
  try {
    body = (await call(`/user/conversations/search?query=${encodeURIComponent(query)}&limit=20`, key)).body;
  } catch (e) {
    noteRateLimit(e, now);
    throw e;
  }
  const items = isObj(body) && Array.isArray(body.conversations) ? body.conversations : Array.isArray(body) ? body : [];
  const message = isObj(body) && typeof body.message === "string" ? body.message.slice(0, 300) : null;
  const db = getVoiceDb();
  const results: OmiSearchResult[] = [];
  for (const item of items) {
    const c = parseOmiConversation(item, now);
    if ("error" in c || isDeletedOmi(db, c.omiId) || results.some((r) => r.omiId === c.omiId)) continue;
    const row = db.get<{ id: number }>(sql`SELECT id FROM voice_conversations WHERE omi_id = ${c.omiId} AND state != 'merged'`);
    const local = row ? getConversation(row.id, now) : null;
    if (local) {
      const { segments: _segments, ...rest } = local;
      results.push({ omiId: c.omiId, conversation: rest, remote: null });
    } else {
      results.push({
        omiId: c.omiId,
        conversation: null,
        remote: { startedAt: c.startedAt, title: c.summary?.title ?? null, emoji: c.summary?.emoji ?? null, overview: c.summary?.overview?.slice(0, 200) ?? null },
      });
    }
  }
  return { results, message };
}

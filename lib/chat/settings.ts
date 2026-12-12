/**
 * 受付のチャット(#1156)の API の鍵。
 * 本番の設定(環境変数 ANTHROPIC_API_KEY)を先に使う。無ければ、人間が画面で入れた鍵(chat_settings)を使う。
 * 鍵の文字は、画面にも記録にも返さない(入っているか・いつ入れたかだけを返す)。
 * バックアップの写しからは消す(scrubChatSecrets)
 */
import Database from "better-sqlite3";
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { ValidationError } from "../tasks";

const KEY = "api_key";
const KEY_AT = "api_key_at";

function get(key: string): string | null {
  return getDb().get<{ value: string }>(sql`SELECT value FROM chat_settings WHERE key = ${key}`)?.value ?? null;
}
function put(key: string, value: string | null) {
  if (value === null) getDb().run(sql`DELETE FROM chat_settings WHERE key = ${key}`);
  else getDb().run(sql`INSERT INTO chat_settings (key, value) VALUES (${key}, ${value}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
}

/** ほかの設定(秘書の呼び名・質問の「今日はここまで」など。#1371)を読む。無ければ null */
export function chatSetting(key: string): string | null {
  return get(key);
}
/** ほかの設定を書く。null で消す */
export function putChatSetting(key: string, value: string | null): void {
  put(key, value);
}

export interface ChatKeyInfo {
  set: boolean;
  /** env = 本番の設定、screen = 画面で入れた鍵 */
  source: "env" | "screen" | null;
  setAt: string | null;
}

export function chatKeyInfo(): ChatKeyInfo {
  if (process.env.ANTHROPIC_API_KEY?.trim()) return { set: true, source: "env", setAt: null };
  const k = get(KEY);
  return k ? { set: true, source: "screen", setAt: get(KEY_AT) } : { set: false, source: null, setAt: null };
}

/**
 * 送り先。ふだんは Claude API。e2e だけ CHAT_API_BASE で偽の API へ向ける。
 * ANTHROPIC_BASE_URL は読まない(開発の機械では、別の用途の値が入っている事がある)
 */
export function chatApiBase(): string {
  return process.env.CHAT_API_BASE?.trim() || "https://api.anthropic.com";
}

/** 呼び出しに使う鍵。無ければ null */
export function chatApiKey(): string | null {
  return process.env.ANTHROPIC_API_KEY?.trim() || get(KEY);
}

/** 鍵の形を確かめる。Claude Console の API の鍵は sk-ant- で始まる */
export function checkChatKey(raw: unknown): string {
  const k = typeof raw === "string" ? raw.trim() : "";
  if (!k) throw new ValidationError("鍵を貼ってください");
  if (!/^sk-ant-[\x21-\x7e]{20,300}$/.test(k))
    throw new ValidationError("Claude の API の鍵は sk-ant- で始まります。Claude Console で作った鍵を、そのまま貼ってください");
  return k;
}

export function setChatKey(raw: unknown, now = new Date()): ChatKeyInfo {
  const k = checkChatKey(raw);
  put(KEY, k);
  put(KEY_AT, now.toISOString());
  return chatKeyInfo();
}

export function clearChatKey(): ChatKeyInfo {
  put(KEY, null);
  put(KEY_AT, null);
  return chatKeyInfo();
}

// ---- 秘書の呼び名(#1371) ----

/**
 * 受付・秘書長・クローンを1人にまとめた「秘書」の呼び名。人間が後から変えられる。
 * 画面の名前と、決まり文(人間があなたをどう呼ぶか)に使う。中の名前(actor の chief・clone、表と口の名前)は変えない
 */
export const SECRETARY_DEFAULT = "秘書";
/** 呼び名の長さの上限(字。絵文字も1字に数える) */
export const SECRETARY_NAME_MAX = 12;
const NAME = "secretary_name";
/** 質問の「今日はここまで」を押した日(日本時間の YYYY-MM-DD。lib/clone/asks.ts が読み書きする) */
export const ASKS_STOP_KEY = "asks_stop_day";
/**
 * バックアップの写しに残してよい設定(秘密ではない物)。ほかの行(API の鍵と、入れた時刻など)は消す。
 * 残す物を名指しにする(新しい設定を足した時に、黙って写しに残らないように)
 */
export const BACKUP_KEEP_SETTINGS: readonly string[] = [NAME, ASKS_STOP_KEY];

/** 今の呼び名。入れていなければ「秘書」 */
export function secretaryName(): string {
  return get(NAME) ?? SECRETARY_DEFAULT;
}

/**
 * 呼び名の形を確かめる。1行・1〜12字。【】と「」は使えない(決まり文と【アプリ】の文の区切りに使うため)。
 * 前後の空白は除く
 */
export function checkSecretaryName(raw: unknown): string {
  const t = typeof raw === "string" ? raw.normalize("NFKC").trim() : "";
  if (!t) throw new ValidationError("呼び名を書いてください");
  if (/[\u0000-\u001f\u007f]/.test(t)) throw new ValidationError("呼び名は1行で書いてください");
  if (Array.from(t).length > SECRETARY_NAME_MAX) throw new ValidationError(`呼び名は${SECRETARY_NAME_MAX}字までです`);
  if (/[【】「」]/.test(t)) throw new ValidationError("呼び名に【】と「」は使えません");
  return t;
}

/** 呼び名を変える。「秘書」に戻した時は、入れた値を消す */
export function setSecretaryName(raw: unknown): string {
  const t = checkSecretaryName(raw);
  put(NAME, t === SECRETARY_DEFAULT ? null : t);
  return secretaryName();
}

/**
 * バックアップの写し(VACUUM INTO で作ったファイル)から、窓の設定のうち秘密の物(API の鍵など)を消す。
 * 秘書の呼び名と「今日はここまで」の日(BACKUP_KEEP_SETTINGS)は、秘密ではないので残す(#1371)。
 * 消した行の跡がファイルに残らないよう、secure_delete を付けて消す
 */
export function scrubChatSecrets(file: string): void {
  const db = new Database(file);
  try {
    db.pragma("secure_delete = ON");
    db.prepare(`DELETE FROM chat_settings WHERE key NOT IN (${BACKUP_KEEP_SETTINGS.map(() => "?").join(", ")})`).run(...BACKUP_KEEP_SETTINGS);
  } finally {
    db.close();
  }
}

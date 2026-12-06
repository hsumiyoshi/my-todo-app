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

/**
 * バックアップの写し(VACUUM INTO で作ったファイル)から、受付の設定を消す。
 * 消した行の跡がファイルに残らないよう、secure_delete を付けて消す
 */
export function scrubChatSecrets(file: string): void {
  const db = new Database(file);
  try {
    db.pragma("secure_delete = ON");
    db.exec("DELETE FROM chat_settings");
  } finally {
    db.close();
  }
}

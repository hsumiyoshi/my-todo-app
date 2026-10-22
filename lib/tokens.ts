import { createHash, randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb } from "./db";

/**
 * 用途ごとの API の鍵(#329)。1本の API_TOKEN を全員で使うと、漏れた時に全部を止めるしかなく、誰の鍵か分からない。
 * - full: 今の API_TOKEN と同じ(読み書き・MCP)。AIの名前に結び付けると、その名前でしか書けない
 * - cron: 毎時の /api/cron だけ
 * - alert: ほかのアプリからの知らせ(/api/alerts)だけ
 * - backup: 暗号化したバックアップ(/api/backup)だけ
 * 値は発行した時に1回だけ見せ、データベースには sha256 だけを残す
 */
export const SCOPES = ["full", "cron", "alert", "backup"] as const;
export type Scope = (typeof SCOPES)[number];

export type ApiToken = {
  id: number;
  name: string;
  actor: string | null;
  scope: Scope;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
};

const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");

/** 鍵の道: 用途の鍵が呼べる API */
const SCOPE_PATHS: Record<Exclude<Scope, "full">, string> = { cron: "/api/cron", alert: "/api/alerts", backup: "/api/backup" };

export function scopeAllows(scope: Scope, path: string | null | undefined): boolean {
  if (scope === "full") return true;
  return path === SCOPE_PATHS[scope];
}

export function issueToken(name: string, actor: string | null, scope: Scope, now = new Date()): { id: number; token: string } {
  const n = name.trim().slice(0, 60);
  if (!n) throw new Error("鍵の名前を入れてください(例: 開発AI、毎時の cron)");
  if (!SCOPES.includes(scope)) throw new Error("用途が読めません");
  const a = actor?.trim().replace(/^ai:/, "").trim().slice(0, 100) || null;
  if (a && !/^[\w.:@-]+$/.test(a)) throw new Error("AIの名前に使えない文字があります");
  const token = `mt_${randomBytes(32).toString("base64url")}`;
  getDb().run(sql`INSERT INTO api_tokens (name, actor, scope, hash, created_at) VALUES (${n}, ${a}, ${scope}, ${hashOf(token)}, ${now.toISOString()})`);
  const id = getDb().get<{ id: number }>(sql`SELECT last_insert_rowid() AS id`)!.id;
  return { id, token };
}

export function listTokens(): ApiToken[] {
  return getDb().all<ApiToken>(sql`SELECT id, name, actor, scope, created_at, last_used_at, revoked_at FROM api_tokens ORDER BY revoked_at IS NOT NULL, id DESC`);
}

export function revokeToken(id: number, now = new Date()): void {
  getDb().run(sql`UPDATE api_tokens SET revoked_at = ${now.toISOString()} WHERE id = ${id} AND revoked_at IS NULL`);
}

/** 取り消していない鍵を探す。使った時刻は1時間に1回だけ書く(呼ぶたびに書き込まない) */
export function findToken(token: string, now = new Date()): ApiToken | null {
  if (!token.startsWith("mt_")) return null;
  const row = getDb().get<ApiToken>(sql`SELECT id, name, actor, scope, created_at, last_used_at, revoked_at FROM api_tokens WHERE hash = ${hashOf(token)} AND revoked_at IS NULL`);
  if (!row) return null;
  if (!row.last_used_at || now.getTime() - Date.parse(row.last_used_at) > 3600_000)
    getDb().run(sql`UPDATE api_tokens SET last_used_at = ${now.toISOString()} WHERE id = ${row.id}`);
  return row;
}

export const hasTokens = () => (getDb().get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM api_tokens WHERE revoked_at IS NULL`)?.n ?? 0) > 0;

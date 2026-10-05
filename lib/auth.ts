import { createHash, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import type { NextRequest } from "next/server";

export const SESSION_COOKIE = "todo_session";

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

export function expectedSessionValue(): string | null {
  const password = process.env.APP_PASSWORD;
  if (!password) return null;
  return sha256(`todo-session:${password}`);
}

export function verifyPassword(input: string): boolean {
  const password = process.env.APP_PASSWORD;
  if (!password) return true;
  return safeEqual(input, password);
}

/** UI(サーバーコンポーネント)側の認証。未ログインなら false */
export async function isUiAuthenticated(): Promise<boolean> {
  const expected = expectedSessionValue();
  if (!expected) return true; // APP_PASSWORD 未設定 = 開発モード
  const store = await cookies();
  const value = store.get(SESSION_COOKIE)?.value;
  return value !== undefined && safeEqual(value, expected);
}

export type Actor = string; // "human" | "ai:<session-id>" など

/**
 * API リクエストの認証と actor 解決。
 * - セッションクッキー → human
 * - Bearer API_TOKEN → X-Actor-Id(なければ ai:unknown)
 */
export function authenticateApi(req: NextRequest): Actor | null {
  // Bearer は開発モード(APP_PASSWORD 未設定)でも先に判定する。
  // そうしないと開発モードで AI の操作がすべて human として記録されてしまう。
  const auth = req.headers.get("authorization");
  const apiToken = process.env.API_TOKEN;
  if (auth?.startsWith("Bearer ") && apiToken) {
    const token = auth.slice("Bearer ".length).trim();
    if (!safeEqual(token, apiToken)) return null;
    // 「ai:」だけ等、接頭辞を外すと空になる名前も「ID未設定」として扱う(空の名指しが共有プールに戻らず残るため)
    const actorId = req.headers.get("x-actor-id")?.trim().replace(/^ai:/, "").trim();
    return actorId ? `ai:${actorId}` : "ai:unknown";
  }

  const expected = expectedSessionValue();
  if (!expected) return "human"; // 開発モード
  const cookieValue = req.cookies.get(SESSION_COOKIE)?.value;
  if (cookieValue !== undefined && safeEqual(cookieValue, expected)) return "human";
  return null;
}

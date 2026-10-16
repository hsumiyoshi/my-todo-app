import { NextRequest, NextResponse } from "next/server";
import { isSessionValid, issueSession, loginFailed, loginSucceeded, loginWait, passwordMissingInProduction, revokeSessions, SESSION_COOKIE, SESSION_DAYS, verifyPassword } from "@/lib/auth";
import { clientIp, sameOrigin } from "@/lib/http";

export async function POST(req: NextRequest) {
  if (!sameOrigin(req.headers)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (passwordMissingInProduction()) return NextResponse.json({ error: "APP_PASSWORD is not set" }, { status: 503 });
  // 失敗が続いた IP(と全体)は、待ち時間が過ぎるまでパスワードを確かめない
  const ip = clientIp(req.headers);
  const wait = loginWait(ip);
  if (wait > 0) {
    const retryAfter = Math.ceil(wait / 1000);
    return NextResponse.json({ error: "too many attempts", retryAfter }, { status: 429, headers: { "Retry-After": String(retryAfter) } });
  }
  const body = await req.json().catch(() => ({}));
  const password = typeof body.password === "string" ? body.password : "";
  if (!verifyPassword(password)) {
    loginFailed(ip);
    return NextResponse.json({ error: "invalid password" }, { status: 401 });
  }
  loginSucceeded(ip);
  const res = NextResponse.json({ ok: true });
  const value = issueSession();
  if (value) {
    res.cookies.set(SESSION_COOKIE, value, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      maxAge: 60 * 60 * 24 * SESSION_DAYS,
      path: "/",
    });
  }
  return res;
}

/** ログアウト。ログイン中なら、発行済みのセッションを全部無効にする(全端末からログアウト) */
export async function DELETE(req: NextRequest) {
  if (!sameOrigin(req.headers)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (isSessionValid(req.cookies.get(SESSION_COOKIE)?.value)) revokeSessions();
  const res = NextResponse.json({ ok: true });
  res.cookies.delete(SESSION_COOKIE);
  return res;
}

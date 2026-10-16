import { NextResponse, type NextRequest } from "next/server";
import { isSessionValid, SESSION_COOKIE } from "@/lib/auth";

/**
 * ログインせずに開ける道。終わりまで固定して書く(前方一致だと /login-x や /iconic なども素通りするため)。
 * ログイン画面・ログインの API・MCP とセッション用の取り出し口(トークンで別に確かめる)・Next の配る静的ファイル・アイコン・マニフェスト・サービスワーカー
 */
export const PUBLIC_PATH = /^\/(login$|login\/|api\/login$|api\/mcp$|api\/agent\/(pending$|recordings\/\d+$)|_next\/|favicon\.ico$|icon\.svg$|icons\/[\w.-]+$|manifest\.webmanifest$|sw\.js$)/;

/** ログイン画面以外は、すべてログインを求める(画面・API・サーバーアクションとも) */
export function middleware(req: NextRequest) {
  if (PUBLIC_PATH.test(req.nextUrl.pathname)) return NextResponse.next();
  if (isSessionValid(req.cookies.get(SESSION_COOKIE)?.value)) return NextResponse.next();
  if (req.nextUrl.pathname.startsWith("/api/")) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  // server actions へは、Next の決まり(x-action-redirect)でログインの画面へ送る。
  // ふつうの redirect では、送った画面が思わぬ応答として例外になり、白い画面になる
  if (req.headers.get("next-action")) return new NextResponse(null, { status: 200, headers: { "x-action-redirect": "/login;push", "content-type": "text/plain" } });
  return NextResponse.redirect(new URL("/login", req.url));
}

export const config = {
  runtime: "nodejs",
  // 静的ファイルの配信は middleware を通さない。それ以外の除外は PUBLIC_PATH で終わりまで固定して判断する
  matcher: ["/((?!_next/static/|_next/image).*)"],
};

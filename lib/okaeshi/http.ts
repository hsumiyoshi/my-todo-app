import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "../auth";

/**
 * お返し帳(#382)の画面の口は、人間の画面だけが使う。AIは MCP の okaeshi_* を、自分に結び付けた鍵で使う
 * (全員で使う鍵では、どの冊も読めない。lib/okaeshi/access.ts)
 */
export function humanOnly(req: NextRequest): NextResponse | null {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "お返し帳の画面の口は人間の画面だけが使えます。AIは MCP の okaeshi_* を使ってください" }, { status: 403 });
  return null;
}

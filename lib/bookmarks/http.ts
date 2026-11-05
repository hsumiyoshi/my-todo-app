import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "../auth";

/**
 * ブックマーク(#518)の画面の口は、人間の画面だけが使う。AIは MCP の bookmark_* で、自分が足した物だけを扱う(lib/bookmarks/mcp.ts)
 */
export function humanOnly(req: NextRequest): NextResponse | null {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "ブックマークの画面の口は人間の画面だけが使えます。AIは MCP の bookmark_* を使ってください" }, { status: 403 });
  return null;
}

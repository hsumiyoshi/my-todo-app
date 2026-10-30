import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "../auth";

/** 聞き取り(#398)の画面の口は、人間の画面だけが使う。AIは MCP の voice_* で、名指しのAIだけが読む(lib/voice/access.ts) */
export function humanOnly(req: NextRequest): NextResponse | null {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "聞き取りの画面の口は人間の画面だけが使えます。AIは MCP の voice_pending を使ってください" }, { status: 403 });
  return null;
}

export const idOf = (v: string) => (/^\d{1,9}$/.test(v) ? Number(v) : null);

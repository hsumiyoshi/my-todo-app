import { NextRequest, NextResponse } from "next/server";
import { isApiTokenValid } from "@/lib/auth";
import { pendingWork } from "@/lib/days";

/**
 * セッション用: 今やる仕事(RENSHU_API_TOKEN)。my-todo の見張り(scripts/queue-check.mjs)が1分ごとに読み、
 * 仕事があればプライベートAIのセッションを起こす。中身(問い・答え)は返さない
 */
export async function GET(req: NextRequest) {
  if (!isApiTokenValid(req.headers.get("authorization"))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({ items: pendingWork() });
}

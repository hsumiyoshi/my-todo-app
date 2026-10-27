import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { appendPageLog } from "@/lib/pageLog";

export const dynamic = "force-dynamic";

/** 1回に受け取る大きさの上限(50件で 10KB ほど) */
const MAX_CHARS = 32_000;

/**
 * 画面が、画面の行き来の記録を送る(#359。lib/pageLog.ts)。
 * 送るのは人間の画面だけなので、AIの鍵では受け付けない
 */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "画面の行き来は人間の画面だけが送れます" }, { status: 403 });
  const text = await req.text();
  if (text.length > MAX_CHARS) return NextResponse.json({ error: "too large" }, { status: 413 });
  let body: { entries?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "JSON が読めません" }, { status: 400 });
  }
  return NextResponse.json({ saved: appendPageLog(body?.entries) });
}

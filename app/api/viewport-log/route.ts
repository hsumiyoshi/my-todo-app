import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { appendViewportLog } from "@/lib/viewportLog";

export const dynamic = "force-dynamic";

/** 1回に受け取る大きさの上限(40件で 8KB ほど) */
const MAX_BYTES = 32_000;

/**
 * ホーム画面アプリが、画面の測り値を送る(#333。lib/viewportLog.ts)。
 * 送るのは人間の画面だけなので、AIの鍵では受け付けない
 */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "画面の測り値は人間の画面だけが送れます" }, { status: 403 });
  const text = await req.text();
  if (text.length > MAX_BYTES) return NextResponse.json({ error: "too large" }, { status: 413 });
  let body: { entries?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "JSON が読めません" }, { status: 400 });
  }
  return NextResponse.json({ saved: appendViewportLog(body?.entries) });
}

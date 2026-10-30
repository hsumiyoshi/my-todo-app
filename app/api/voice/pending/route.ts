import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { pendingCount } from "@/lib/voice/store";

export const dynamic = "force-dynamic";

/**
 * 区切れて要約を待つ会話の数(#398)。聞き取りAIの1分ごとの見張りが使う。
 * 数だけで中身は返さないので、鍵のあるAIなら名前を問わない
 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({ pending: pendingCount() });
}

import { NextRequest, NextResponse } from "next/server";
import { ValidationError } from "@/lib/tasks";
import { humanOnly } from "@/lib/voice/http";
import { searchConversations } from "@/lib/voice/store";

export const dynamic = "force-dynamic";

/**
 * 聞き取り(#398)の会話の一覧(新しい順)。人間の画面だけ。
 * q(言葉)・from・to(日本時間の日付)・kept=1(残す会話だけ)で絞れる(#398 の D・F)
 */
export async function GET(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const p = req.nextUrl.searchParams;
  try {
    const conversations = searchConversations({
      q: p.get("q") ?? undefined,
      from: p.get("from") ?? undefined,
      to: p.get("to") ?? undefined,
      kept: p.get("kept") === "1",
      limit: 100,
    });
    return NextResponse.json({ conversations });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

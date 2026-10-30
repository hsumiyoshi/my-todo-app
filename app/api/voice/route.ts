import { NextRequest, NextResponse } from "next/server";
import { humanOnly } from "@/lib/voice/http";
import { listConversations } from "@/lib/voice/store";

export const dynamic = "force-dynamic";

/** 聞き取り(#398)の会話の一覧(新しい順)。人間の画面だけ */
export async function GET(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  return NextResponse.json({ conversations: listConversations(100) });
}

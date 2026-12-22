import { NextRequest, NextResponse } from "next/server";
import { humanOnly } from "@/lib/voice/http";
import { listDigests } from "@/lib/voice/store";
import { listHandoffs } from "@/lib/voice/handoff";
import { listDayNotes } from "@/lib/recall";

export const dynamic = "force-dynamic";

/**
 * 聞き取りAIが書いた1日のまとめ・1週の振り返り(#398 の E)と、持ち場ごとの引き継ぎ(#1202)。新しい期間から。人間の画面だけ。
 * 引き継ぎは AI に渡す物なので、人間も同じ物を読めるようにする(AI だけが知る物を作らない)
 * notes は、人間が書いた自分だけの日記(#1215)
 */
export async function GET(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  return NextResponse.json({ digests: listDigests(14), handoffs: listHandoffs(14), notes: listDayNotes() });
}

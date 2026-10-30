import { NextRequest, NextResponse } from "next/server";
import { humanOnly } from "@/lib/voice/http";
import { listDigests } from "@/lib/voice/store";

export const dynamic = "force-dynamic";

/** 聞き取りAIが書いた1日のまとめ・1週の振り返り(#398 の E)。新しい期間から。人間の画面だけ */
export async function GET(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  return NextResponse.json({ digests: listDigests(14) });
}

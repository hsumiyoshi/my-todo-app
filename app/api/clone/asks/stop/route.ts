import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { asksStoppedToday, resumeAsks, stopAsksToday, visibleOpenAskCount } from "@/lib/clone/asks";

export const dynamic = "force-dynamic";

/**
 * 秘書からの質問の「今日はここまで」(#1371)。{ stop: true } で、日本時間の次の日まで新しい質問を作らない
 * (答えていない質問も、明日まで窓に出さない)。{ stop: false } でやめる(押し間違えた時)。人間だけ(AI の鍵は 403)
 */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "秘書の質問を止めるのは、人間だけです" }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { stop?: unknown } | null;
  if (typeof body?.stop !== "boolean") return NextResponse.json({ error: "stop は true か false です" }, { status: 400 });
  if (body.stop) stopAsksToday();
  else resumeAsks();
  return NextResponse.json({ stoppedToday: asksStoppedToday(), count: visibleOpenAskCount() });
}

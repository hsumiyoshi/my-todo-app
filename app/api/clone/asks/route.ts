import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { visibleOpenAsks } from "@/lib/clone/asks";
import { withRefTitles } from "@/lib/taskRefTitles";

export const dynamic = "force-dynamic";

/**
 * 秘書長からの質問(#1336)のうち、答えていない物(古い順)。人間の画面だけが読む(AI の鍵は 403)。
 * 受付の窓は GET /api/chat の chief.asks で読む。ここは、ほかの画面から読む時の口
 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "秘書からの質問は、人間だけが読みます" }, { status: 403 });
  // 「今日はここまで」の日は出さない(窓と、窓を開くボタンの数と同じ。#1371)
  // 文の中のタスクの番号には、題名と ID を添える(#1429。人間だけが読む口なので、題名を返してよい)
  const asks = withRefTitles(visibleOpenAsks());
  return NextResponse.json({ asks, count: asks.length });
}

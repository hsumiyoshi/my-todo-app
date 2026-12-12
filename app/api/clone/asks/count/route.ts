import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { visibleOpenAskCount } from "@/lib/clone/asks";
import { secretaryName } from "@/lib/chat/settings";

export const dynamic = "force-dynamic";

/**
 * 秘書からの質問(#1336)のうち、答えていない数(「今日はここまで」の日は0)と、秘書の呼び名(#1371)。
 * 窓を開くボタンに小さく出し、画面の名前に使う。人間の画面だけ(AI の鍵は 403)。質問の回は動かさない
 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "秘書からの質問は、人間だけが読みます" }, { status: 403 });
  return NextResponse.json({ open: visibleOpenAskCount(), name: secretaryName() });
}

import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { openAskCount } from "@/lib/clone/asks";

export const dynamic = "force-dynamic";

/**
 * 秘書長からの質問(#1336)のうち、答えていない数。受付を開くボタンに小さく出す。人間の画面だけ(AI の鍵は 403)。
 * 質問の回は動かさない
 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "秘書長からの質問は、人間だけが読みます" }, { status: 403 });
  return NextResponse.json({ open: openAskCount() });
}

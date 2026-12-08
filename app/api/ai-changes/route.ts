import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { listAiChanges, unseenAiChangeCount } from "@/lib/aiChanges";

export const dynamic = "force-dynamic";

/**
 * AI が変えた物(#1227)。AI が人間のタスクと日の注記に、足した・変えた・消した物の一覧。
 * 既定は見ていない物だけ、?all=1 で見た物も。新しい順に200件まで。人間の画面だけ(AI の鍵は 403)
 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "「AI が変えた物」は人間の画面だけが読みます" }, { status: 403 });
  const all = req.nextUrl.searchParams.get("all") === "1";
  return NextResponse.json({ items: listAiChanges({ all }), unseen: unseenAiChangeCount() });
}

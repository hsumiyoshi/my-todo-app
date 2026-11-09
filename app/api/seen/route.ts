import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { isNewsScreen, markSeen } from "@/lib/navNews";

export const dynamic = "force-dynamic";

/**
 * おすすめ・聞き取りの画面を開いた印(#566)。メニューの新着の数を0にする。人間の画面だけ。
 * 本文 { screen: "suggest" | "voice" }
 */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "画面を開いた印は、人間の画面だけが付けられます" }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { screen?: unknown } | null;
  if (!isNewsScreen(body?.screen)) return NextResponse.json({ error: "screen は suggest か voice を指定してください" }, { status: 400 });
  return NextResponse.json({ seenAt: markSeen(body.screen) });
}

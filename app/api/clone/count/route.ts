import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { pendingCount } from "@/lib/clone/store";
import { offerCount } from "@/lib/clone/drafts";
import { chiefKindStats } from "@/lib/chief/cards";

export const dynamic = "force-dynamic";

/**
 * クローン(#1261)の、人間がまだ見ていない案の数と「任せますか」の数(秘書長の振り分け・順番決めも。#1348)。AI の画面の「クローン(N)」に出す。
 * 人間の画面だけ。週の回は動かさない
 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "クローンの画面は、人間だけが読みます" }, { status: 403 });
  return NextResponse.json({ pending: pendingCount() + offerCount() + chiefKindStats().filter((k) => k.offer).length });
}

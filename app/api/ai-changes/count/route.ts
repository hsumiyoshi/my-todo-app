import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { unseenAiChangeCount } from "@/lib/aiChanges";

export const dynamic = "force-dynamic";

/** AI が変えた物(#1227)のうち、まだ見ていない数。AI の画面の「AI が変えた物(N)」に出す。人間の画面だけ */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "「AI が変えた物」は人間の画面だけが読みます" }, { status: 403 });
  return NextResponse.json({ unseen: unseenAiChangeCount() });
}

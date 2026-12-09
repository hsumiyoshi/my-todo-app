import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { pendingCount } from "@/lib/clone/store";

export const dynamic = "force-dynamic";

/** クローン(#1261)の、人間がまだ見ていない案の数。AI の画面の「クローン(N)」に出す。人間の画面だけ。週の回は動かさない */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "クローンの画面は、人間だけが読みます" }, { status: 403 });
  return NextResponse.json({ pending: pendingCount() });
}

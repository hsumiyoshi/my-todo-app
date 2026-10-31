import { NextRequest, NextResponse } from "next/server";
import { humanOnly } from "@/lib/lifelog/http";
import { recentDays } from "@/lib/lifelog/store";

export const dynamic = "force-dynamic";

/** 記録のある日(新しい順)と種類ごとの件数(#406)。人間の画面だけ */
export async function GET(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  return NextResponse.json({ days: recentDays(31) });
}

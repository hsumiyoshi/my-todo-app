import { NextRequest, NextResponse } from "next/server";
import { humanOnly } from "@/lib/lifeplan/http";
import { getReview } from "@/lib/lifeplan/review";
import { LifeplanInputError } from "@/lib/lifeplan/store";
import { todayStr } from "@/lib/tasks";

export const dynamic = "force-dynamic";

/** 棚卸し(#494)のある年の問い・答え・時間の使い方と、前の年の分。人間の画面だけ */
export async function GET(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const year = req.nextUrl.searchParams.get("year") ?? todayStr().slice(0, 4);
  try {
    return NextResponse.json(getReview(year), { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof LifeplanInputError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

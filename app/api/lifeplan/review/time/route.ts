import { NextRequest, NextResponse } from "next/server";
import { humanOnly } from "@/lib/lifeplan/http";
import { setTimeUse } from "@/lib/lifeplan/review";
import { LifeplanInputError } from "@/lib/lifeplan/store";

export const dynamic = "force-dynamic";

/** 1週間の時間の使い方を書く(全部空なら消す)。人間の画面だけ */
export async function PUT(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const body = await req.json().catch(() => null);
  try {
    return NextResponse.json({ hours: setTimeUse(body, new Date().toISOString()) });
  } catch (e) {
    if (e instanceof LifeplanInputError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

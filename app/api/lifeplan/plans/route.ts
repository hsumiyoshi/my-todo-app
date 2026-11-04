import { NextRequest, NextResponse } from "next/server";
import { humanOnly } from "@/lib/lifeplan/http";
import { savePlans } from "@/lib/lifeplan/planStore";
import { LifeplanInputError } from "@/lib/lifeplan/store";

export const dynamic = "force-dynamic";

/** 働き方の案(#496)の並びを丸ごと残す。人間の画面だけ */
export async function PUT(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const body = (await req.json().catch(() => null)) as { plans?: unknown } | null;
  try {
    return NextResponse.json({ plans: savePlans(body?.plans, new Date().toISOString()) });
  } catch (e) {
    if (e instanceof LifeplanInputError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

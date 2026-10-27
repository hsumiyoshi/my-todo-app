import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { computeNudges } from "@/lib/nudges";

export const dynamic = "force-dynamic";

/** ホームの「今日の始め」のカードに出す数と、運用の点検(#359。lib/nudges.ts) */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json(computeNudges());
}

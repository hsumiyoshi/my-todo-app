import { NextRequest, NextResponse } from "next/server";
import { ValidationError } from "@/lib/tasks";
import { humanOnly } from "@/lib/lifelog/http";
import { getWeeklySettings, lastPoint, saveWeeklySettings, sideJobCandidates } from "@/lib/lifelog/week";

export const dynamic = "force-dynamic";

/** 集計の設定(#448。名札・副業の印・AIに見せるか)と、副業の候補・地図の真ん中にする最後の点。人間の画面だけ */
export async function GET(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  return NextResponse.json({ settings: getWeeklySettings(), candidates: sideJobCandidates(), lastPoint: lastPoint() });
}

/** 設定を書き換える。送った欄だけ変わる */
export async function PUT(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const body = await req.json().catch(() => null);
  try {
    return NextResponse.json({ settings: saveWeeklySettings(body) });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

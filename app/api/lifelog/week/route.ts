import { NextRequest, NextResponse } from "next/server";
import { ValidationError } from "@/lib/tasks";
import { humanOnly } from "@/lib/lifelog/http";
import { getWeeklySettings, resolveWeekStart, weekSummary } from "@/lib/lifelog/week";
import { refreshWeekWeather } from "@/lib/lifelog/weather";

export const dynamic = "force-dynamic";

/** 記録庫の週の集計(#448。start=週の始まりの日付、無ければ今週)。人間の画面用。AI は MCP の lifelog_week で同じ数を読む */
export async function GET(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  try {
    const start = req.nextUrl.searchParams.get("start") ?? undefined;
    // 天気は足りない日だけ聞く(#497)。聞けなくても集計は出す
    await refreshWeekWeather(resolveWeekStart(start), getWeeklySettings().weather);
    return NextResponse.json(weekSummary(start));
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { getWeather, WEATHER_AREA } from "@/lib/weather";

export const dynamic = "force-dynamic";

/** カレンダーの天気(#330)。今日から7日先までの、気象庁の予報(東京地方) */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const weather = await getWeather();
  return NextResponse.json({ ...weather, area: WEATHER_AREA.name, source: "気象庁" });
}

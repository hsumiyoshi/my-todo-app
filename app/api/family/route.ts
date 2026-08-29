import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { familyCalConfigured, fetchFamilyEvents } from "@/lib/familycal";

/** 家族カレンダー(iCloud共有・読み取り専用)の今後の予定 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!familyCalConfigured()) {
    return NextResponse.json({ configured: false, events: [], calendars: [] });
  }
  try {
    const days = Number(req.nextUrl.searchParams.get("days") ?? 14);
    const { events, calendars } = await fetchFamilyEvents(
      Number.isFinite(days) ? Math.min(Math.max(days, 1), 60) : 14
    );
    return NextResponse.json({ configured: true, events, calendars });
  } catch (err) {
    console.error("family calendar fetch failed:", err);
    return NextResponse.json(
      { configured: true, error: "カレンダーの取得に失敗しました(認証情報を確認)", events: [], calendars: [] },
      { status: 502 }
    );
  }
}

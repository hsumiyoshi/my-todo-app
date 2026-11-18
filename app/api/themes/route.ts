import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { getFrameSettings } from "@/lib/frames";
import { themeOverview } from "@/lib/themes";

export const dynamic = "force-dynamic";

/** テーマのページ(#736)。テーマごとの計画(段・進み具合・メモ)と、計画に入っていないタスク */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const settings = getFrameSettings();
  return NextResponse.json({ themes: themeOverview(settings), categories: settings.categories });
}

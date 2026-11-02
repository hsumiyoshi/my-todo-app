import { NextRequest, NextResponse } from "next/server";
import { ValidationError } from "@/lib/tasks";
import { humanOnly } from "@/lib/lifelog/http";
import { weekSummary } from "@/lib/lifelog/week";

export const dynamic = "force-dynamic";

/** 記録庫の週の集計(#448。start=週の始まりの日付、無ければ今週)。人間の画面用。AI は MCP の lifelog_week で同じ数を読む */
export async function GET(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  try {
    return NextResponse.json(weekSummary(req.nextUrl.searchParams.get("start") ?? undefined));
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

import { NextRequest, NextResponse } from "next/server";
import { ValidationError } from "@/lib/tasks";
import { humanOnly } from "@/lib/lifelog/http";
import { jstDay, listDay } from "@/lib/lifelog/store";

export const dynamic = "force-dynamic";

/** 記録庫(#406)の1日分(day=YYYY-MM-DD、無ければ今日・日本時間)。人間の画面だけ */
export async function GET(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  try {
    return NextResponse.json(listDay(req.nextUrl.searchParams.get("day") ?? jstDay(new Date().toISOString())));
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

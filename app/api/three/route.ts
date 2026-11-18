import { NextRequest, NextResponse } from "next/server";
import { humanOnly, guarded } from "@/lib/three/http";
import { threeOverview } from "@/lib/three/overview";
import { decideDay, undecideDay } from "@/lib/three/store";

export const dynamic = "force-dynamic";

/**
 * 今日の3つ(#730)。GET ?date=YYYY-MM-DD&evening=1 で、カードに出す物を1回で返す。
 * 日付と夜かどうかは、画面の時計で決める(朝4時で区切る。lib/todayThree.ts の dayOf)
 */
export async function GET(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const date = req.nextUrl.searchParams.get("date") ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return NextResponse.json({ error: "date は YYYY-MM-DD で送ってください" }, { status: 400 });
  return NextResponse.json(threeOverview(date, req.nextUrl.searchParams.get("evening") === "1"));
}

/** 「これでいく」{ date, picks }。決め直す時も同じ */
export async function PUT(req: NextRequest) {
  return guarded(req, (b) => ({ plan: decideDay(b.date, b.picks) }));
}

/** 「決め直す」{ date }。3つは残したまま、決める前に戻す */
export async function PATCH(req: NextRequest) {
  return guarded(req, (b) => ({ plan: undecideDay(b.date) }));
}

import { NextRequest, NextResponse } from "next/server";
import { handleError } from "@/lib/api";
import { setCondition } from "@/lib/days";
import { sameOrigin } from "@/lib/http";

/** 今日の調子(good / normal / tired) */
export async function POST(req: NextRequest, { params }: { params: Promise<{ date: string }> }) {
  if (!sameOrigin(req.headers)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  try {
    const { date } = await params;
    const body = await req.json().catch(() => ({}));
    return NextResponse.json({ day: setCondition(date, String(body.condition ?? "")) });
  } catch (err) {
    return handleError(err);
  }
}

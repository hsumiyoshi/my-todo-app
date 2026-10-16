import { NextRequest, NextResponse } from "next/server";
import { handleError } from "@/lib/api";
import { submit } from "@/lib/days";
import { sameOrigin } from "@/lib/http";

/** 録った物を送り、次の段へ進める(セッションが拾う) */
export async function POST(req: NextRequest, { params }: { params: Promise<{ date: string }> }) {
  if (!sameOrigin(req.headers)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  try {
    const { date } = await params;
    return NextResponse.json({ day: submit(date) });
  } catch (err) {
    return handleError(err);
  }
}

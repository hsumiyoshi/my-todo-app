import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { markAiChangesSeen } from "@/lib/aiChanges";
import { ValidationError } from "@/lib/tasks";

/** 「見た」を付ける(#1227)。{ keys }。無い key は飛ばし、付けた数を返す。人間だけ */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "「見た」を付けるのは人間です" }, { status: 403 });
  const body = ((await req.json().catch(() => null)) ?? {}) as { keys?: unknown };
  try {
    return NextResponse.json({ seen: markAiChangesSeen(body.keys) });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

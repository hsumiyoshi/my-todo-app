import { NextRequest, NextResponse } from "next/server";
import { ValidationError } from "@/lib/tasks";
import { humanOnly } from "@/lib/lifelog/http";
import { setMood } from "@/lib/lifelog/store";

export const dynamic = "force-dynamic";

/** 画面から気分を押す(#497。{ day, score: 1〜5 か null })。人間の画面だけ。ショートカットは受け口(/api/lifelog/in)へ type=mood で送る */
export async function PUT(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const body = (await req.json().catch(() => null)) as { day?: unknown; score?: unknown } | null;
  try {
    return NextResponse.json({ mood: setMood(body?.day, body?.score ?? null) });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

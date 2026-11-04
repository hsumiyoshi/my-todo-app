import { NextRequest, NextResponse } from "next/server";
import { humanOnly } from "@/lib/lifeplan/http";
import { listChoices, setChoice } from "@/lib/lifeplan/planStore";
import { LifeplanInputError } from "@/lib/lifeplan/store";
import { todayStr } from "@/lib/tasks";

export const dynamic = "force-dynamic";

/** その年に選んだ働き方の案に印を付ける({ year, planId: 0 は今のまま・null は外す })。人間の画面だけ */
export async function PUT(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const body = (await req.json().catch(() => null)) as { year?: unknown; planId?: unknown } | null;
  try {
    setChoice(body?.year, body?.planId ?? null, Number(todayStr().slice(0, 4)), new Date().toISOString());
    return NextResponse.json({ choices: listChoices() });
  } catch (e) {
    if (e instanceof LifeplanInputError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

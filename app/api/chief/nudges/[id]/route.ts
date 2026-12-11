import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { ValidationError } from "@/lib/tasks";
import { markNudgeWrong } from "@/lib/chief/nudge";
import { cloneState } from "@/lib/clone/state";

export const dynamic = "force-dynamic";

/**
 * 秘書長のつつき(#1348)に「違う」を押す。その詰まりは、もうつつかず、提案も出さない。人間だけ(AI の鍵は 403)。
 * POST { action: "wrong" }
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "「違う」を押せるのは、人間だけです" }, { status: 403 });
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "番号が違います" }, { status: 400 });
  const body = (await req.json().catch(() => null)) as { action?: unknown } | null;
  if (body?.action !== "wrong") return NextResponse.json({ error: "action は wrong です" }, { status: 400 });
  try {
    return NextResponse.json({ nudge: markNudgeWrong(id), state: cloneState() });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

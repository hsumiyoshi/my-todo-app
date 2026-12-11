import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { ValidationError } from "@/lib/tasks";
import { clearBottleneck, setBottleneck } from "@/lib/chief/bottleneck";

export const dynamic = "force-dynamic";

/**
 * 今の詰まり(#1348)を決める・外す。人間だけ(AI の鍵は 403)。AI は GET /api/plans と get_briefing で読むだけ。
 * POST { action: "set", plan: 計画のキー, task: 段のタスクID } / { action: "clear", plan: 計画のキー }
 */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "今の詰まりを決めるのは、人間だけです" }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { action?: unknown; plan?: unknown; task?: unknown } | null;
  try {
    if (body?.action === "set") return NextResponse.json({ bottleneck: setBottleneck(body.plan, body.task) });
    if (body?.action === "clear") return NextResponse.json({ bottleneck: clearBottleneck(body.plan) });
    return NextResponse.json({ error: "action は set か clear です" }, { status: 400 });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

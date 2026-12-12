import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { ValidationError } from "@/lib/tasks";
import { setChiefKind } from "@/lib/chief/cards";
import { cloneState } from "@/lib/clone/state";
import { postGrowthLines } from "@/lib/clone/growth";

export const dynamic = "force-dynamic";

/**
 * 秘書長の振り分け・順番決め(#1348)を任せる(enable)・やめる(disable)・「まだ」と返す(decline)。人間だけ(AI の鍵は 403)。
 * POST { kind: "route" | "order", action }
 */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "任せる種類を決めるのは、人間だけです" }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { kind?: unknown; action?: unknown } | null;
  try {
    const kind = setChiefKind(body?.kind, body?.action);
    // 新しく任せた種類は、窓に育ちの1行を出す(#1371。通知は送らない)
    // 任せた事は残っている。1行を出せなくても、失敗とは返さない(記録だけ残す)
    if (body?.action === "enable") {
      try {
        postGrowthLines();
      } catch (e) {
        console.error("growth: post failed", e instanceof Error ? e.message : e);
      }
    }
    return NextResponse.json({ kind, state: cloneState() });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

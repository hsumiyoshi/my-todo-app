import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { answerSuggestion } from "@/lib/suggest/store";
import { todayStr, ValidationError } from "@/lib/tasks";

export const dynamic = "force-dynamic";

/** AIのおすすめ(#401)の1件に答える。{ action: today | later | dismiss | task }。人間の画面だけ */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "おすすめに答えるのは人間の画面だけでできます" }, { status: 403 });
  const raw = (await params).id;
  if (!/^\d{1,9}$/.test(raw)) return NextResponse.json({ error: "not found" }, { status: 404 });
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  try {
    return NextResponse.json(answerSuggestion(Number(raw), body?.action, todayStr()));
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: e.message.includes("見つかりません") ? 404 : 400 });
    throw e;
  }
}

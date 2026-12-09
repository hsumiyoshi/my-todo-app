import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { ValidationError } from "@/lib/tasks";
import { actOnWant } from "@/lib/clone/store";
import { cloneState } from "@/lib/clone/state";

export const dynamic = "force-dynamic";

/**
 * クローン(#1261)のやりたい事を、人間が扱う。人間だけ(AI の鍵は 403)。
 * POST { action: "decide" | "edit" | "drop" | "undrop", text?, weight? }。edit は文と重みを直して決める
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "やりたい事を決めるのは、人間だけです" }, { status: 403 });
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "やりたい事の番号が違います" }, { status: 400 });
  const body = (await req.json().catch(() => null)) as { action?: unknown; text?: unknown; weight?: unknown } | null;
  if (!body) return NextResponse.json({ error: "invalid json body" }, { status: 400 });
  try {
    const want = actOnWant(id, body);
    return NextResponse.json({ want, state: cloneState() });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

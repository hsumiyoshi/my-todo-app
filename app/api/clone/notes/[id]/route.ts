import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { ValidationError } from "@/lib/tasks";
import { actOnNote } from "@/lib/clone/store";
import { cloneState } from "@/lib/clone/state";

export const dynamic = "force-dynamic";

/**
 * クローン(#1261)の決まりの案を、人間が採る・外す。人間だけ(AI の鍵は 403)。
 * POST { action: "adopt" | "drop" }。採った決まりだけを、クローンが次の回から読む
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "クローンの決まりを決めるのは、人間だけです" }, { status: 403 });
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "決まりの番号が違います" }, { status: 400 });
  const body = (await req.json().catch(() => null)) as { action?: unknown } | null;
  if (!body) return NextResponse.json({ error: "invalid json body" }, { status: 400 });
  try {
    const note = actOnNote(id, body.action);
    return NextResponse.json({ note, state: cloneState() });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

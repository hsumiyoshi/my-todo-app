import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { ValidationError } from "@/lib/tasks";
import { markCloneAnswerWrong } from "@/lib/clone/drafts";
import { cloneState } from "@/lib/clone/state";

export const dynamic = "force-dynamic";

/**
 * クローンの答えに、人間が「違う」を押す(#1336)。人間だけ(AI の鍵は 403)。POST { action: "wrong" }。
 * その種類を任せるのをやめ、タスクに人間のコメント(もう一度聞いてほしい)を書く。2回目は断る(400)
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "クローンの答えに「違う」を押せるのは、人間だけです" }, { status: 403 });
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "答えの番号が違います" }, { status: 400 });
  const body = (await req.json().catch(() => null)) as { action?: unknown } | null;
  if (!body) return NextResponse.json({ error: "invalid json body" }, { status: 400 });
  if (body.action !== "wrong") return NextResponse.json({ error: "action は wrong です" }, { status: 400 });
  try {
    const answer = markCloneAnswerWrong(id);
    return NextResponse.json({ answer, state: cloneState() });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

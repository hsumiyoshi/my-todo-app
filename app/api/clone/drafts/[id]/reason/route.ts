import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { ValidationError } from "@/lib/tasks";
import { addDraftReason } from "@/lib/clone/reason";

export const dynamic = "force-dynamic";

/**
 * 秘書の下書きと違う返事に、一言の訳を残す({ reason })。人間だけ(AI の鍵は 403。#1439)。
 * 訳は、あなたの言葉の決まりになり、秘書が次から読む。その返事への「決め手は何ですか」の質問は作らない
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "返事の訳を書くのは、人間だけです" }, { status: 403 });
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "下書きの番号が違います" }, { status: 400 });
  const body = (await req.json().catch(() => null)) as { reason?: unknown } | null;
  if (!body) return NextResponse.json({ error: "invalid json body" }, { status: 400 });
  try {
    return NextResponse.json(addDraftReason(id, body.reason));
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

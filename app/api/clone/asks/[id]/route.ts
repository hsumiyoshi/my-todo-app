import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { ValidationError } from "@/lib/tasks";
import { answerAsk, dismissAsk, openAskCount } from "@/lib/clone/asks";

export const dynamic = "force-dynamic";

/**
 * 秘書長からの質問(#1336)に、人間が答える({ action: "answer", answer })か、「今は答えない」({ action: "dismiss" })。人間だけ(AI の鍵は 403)。
 * 答えは「問い → 答え」の決まりになり、クローンと受付が次から読む。返すのは、その質問と、答えていない数
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "秘書長からの質問に答えるのは、人間だけです" }, { status: 403 });
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "質問の番号が違います" }, { status: 400 });
  const body = (await req.json().catch(() => null)) as { action?: unknown; answer?: unknown } | null;
  if (!body) return NextResponse.json({ error: "invalid json body" }, { status: 400 });
  try {
    if (body.action === "answer") return NextResponse.json({ ask: answerAsk(id, body.answer), count: openAskCount() });
    if (body.action === "dismiss") return NextResponse.json({ ask: dismissAsk(id), count: openAskCount() });
    return NextResponse.json({ error: "action は answer か dismiss です" }, { status: 400 });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

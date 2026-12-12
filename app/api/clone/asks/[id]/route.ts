import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { ValidationError } from "@/lib/tasks";
import { answerAsk, dismissAsk, visibleOpenAskCount } from "@/lib/clone/asks";
import { kickAsksChain } from "@/lib/clone/run";

export const dynamic = "force-dynamic";

/**
 * 秘書からの質問(#1336)に、人間が答える({ action: "answer", answer })か、「今は答えない」({ action: "dismiss" })。人間だけ(AI の鍵は 403)。
 * 答えは「問い → 答え」の決まりになり、秘書が次から読む。返すのは、その質問と、答えていない数。
 * 答え終えた時、秘書がまだ確かめたい事があれば、次の質問の回を後ろで動かし始める(#1371。thinking = true。待たない)
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "秘書からの質問に答えるのは、人間だけです" }, { status: 403 });
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "質問の番号が違います" }, { status: 400 });
  const body = (await req.json().catch(() => null)) as { action?: unknown; answer?: unknown } | null;
  if (!body) return NextResponse.json({ error: "invalid json body" }, { status: 400 });
  try {
    if (body.action === "answer") {
      const ask = answerAsk(id, body.answer);
      const thinking = kickAsksChain();
      return NextResponse.json({ ask, count: visibleOpenAskCount(), thinking });
    }
    if (body.action === "dismiss") return NextResponse.json({ ask: dismissAsk(id), count: visibleOpenAskCount(), thinking: false });
    return NextResponse.json({ error: "action は answer か dismiss です" }, { status: 400 });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

import { NextRequest, NextResponse } from "next/server";
import { anonymousWriteError, authenticateApi } from "@/lib/auth";
import { ValidationError } from "@/lib/tasks";
import { answerStall, stallReport } from "@/lib/chief/stallReport";

export const dynamic = "force-dynamic";

/**
 * 秘書の朝の報告(#1754)。止まっているタスクから、きょう人間に聞く事(多くて3件)。人間の画面だけが使う。
 * GET: 今日の報告。朝7時より前と、報告の無い日は null。
 * POST { id, act: "use" } = この案で進める / { id, act: "reply", text } = 返事を書く / { id, act: "wrong" } = 違う(もう聞かない)
 *      { id, act: "undo" } = 元に戻す
 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "秘書の朝の報告は、人間の画面だけが読みます" }, { status: 403 });
  return NextResponse.json({ report: stallReport() });
}

export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const anonymous = anonymousWriteError(actor);
  if (anonymous) return NextResponse.json({ error: anonymous }, { status: 400 });
  if (actor !== "human") return NextResponse.json({ error: "秘書の朝の報告に答えるのは、人間だけです" }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { id?: unknown; act?: unknown; text?: unknown } | null;
  try {
    answerStall(body?.id, body?.act, body?.text, actor);
    return NextResponse.json({ report: stallReport() });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

import { NextRequest, NextResponse } from "next/server";
import { taskRefs, ValidationError } from "@/lib/tasks";
import { humanOnly } from "@/lib/voice/http";
import { OmiApiError, searchOmi } from "@/lib/voice/omiApi";

export const dynamic = "force-dynamic";

/**
 * 意味で探す(#1131)。Omi の開発者API の検索を呼び、意味の近い会話を返す。人間の画面だけ。
 * こちらにある会話は、こちらの会話として返す(タスクの番号と題名も)。まだ届いていない会話は、Omi の題名だけ
 */
export async function GET(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  try {
    const { results, message } = await searchOmi(req.nextUrl.searchParams.get("q"));
    const ids = results.flatMap((r) => r.conversation?.taskIds ?? []);
    const tasks = Object.fromEntries(taskRefs(ids).map((t) => [t.id, t]));
    return NextResponse.json({ results, message, tasks });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    if (e instanceof OmiApiError) return NextResponse.json({ error: e.message }, { status: 502 });
    throw e;
  }
}

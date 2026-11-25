import { NextRequest, NextResponse } from "next/server";
import { taskRefs, ValidationError } from "@/lib/tasks";
import { humanOnly } from "@/lib/voice/http";
import { omiOnlySummaries, searchConversations } from "@/lib/voice/store";

export const dynamic = "force-dynamic";

/**
 * 聞き取り(#398)の会話の一覧(新しい順)。人間の画面だけ。
 * q(言葉)・from・to(日本時間の日付)・kept=1(残す会話だけ)で絞れる(#398 の D・F)
 * 会話に付いたタスクの番号と題名も返す(#474)。件数だけでは、2つの会話に同じタスクが付いた時に多く見えた
 * Omi の要約だけが届いた会話(全文の無い物。#813)は omiOnly に返す。画面は、始まりの時刻で会話と並べる
 */
export async function GET(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const p = req.nextUrl.searchParams;
  try {
    const filter = {
      q: p.get("q") ?? undefined,
      from: p.get("from") ?? undefined,
      to: p.get("to") ?? undefined,
      kept: p.get("kept") === "1",
      limit: 100,
    };
    const conversations = searchConversations(filter);
    const omiOnly = omiOnlySummaries(filter);
    const tasks = Object.fromEntries(taskRefs(conversations.flatMap((c) => c.taskIds)).map((t) => [t.id, t]));
    return NextResponse.json({ conversations, omiOnly, tasks });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

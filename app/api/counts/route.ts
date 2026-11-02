import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { countsByStatus, staleTasks } from "@/lib/tasks";
import { yourTurnCounts } from "@/lib/waitOn";

export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const assignee = req.nextUrl.searchParams.get("assignee_type") ?? undefined;
  // 滞留の数はサイドバーだけが使う。stale=0 の呼び出し(スマホのメニュー・ホライズン)では数えない(#457)
  const withStale = req.nextUrl.searchParams.get("stale") !== "0";
  // あなたの番(報告・質問)は、手続きを待っている物を数えない。待っている数は waiting で別に返す(#460)
  const turn = yourTurnCounts();
  return NextResponse.json({
    counts: countsByStatus(assignee),
    review: turn.review,
    questions: turn.questions,
    waiting: turn.waiting,
    ...(withStale ? { stale: staleTasks().length } : {}),
  });
}

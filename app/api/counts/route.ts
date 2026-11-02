import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { countsByStatus, countUnreviewed, staleTasks } from "@/lib/tasks";
import { countOpenQuestions } from "@/lib/questions";

export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const assignee = req.nextUrl.searchParams.get("assignee_type") ?? undefined;
  // 滞留の数はサイドバーだけが使う。stale=0 の呼び出し(スマホのメニュー・ホライズン)では数えない(#457)
  const withStale = req.nextUrl.searchParams.get("stale") !== "0";
  return NextResponse.json({
    counts: countsByStatus(assignee),
    review: countUnreviewed(),
    questions: countOpenQuestions(),
    ...(withStale ? { stale: staleTasks().length } : {}),
  });
}

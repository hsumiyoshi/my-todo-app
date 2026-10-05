import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { countsByStatus, listUnreviewed, staleTasks } from "@/lib/tasks";
import { listOpenQuestions } from "@/lib/questions";

export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const assignee = req.nextUrl.searchParams.get("assignee_type") ?? undefined;
  return NextResponse.json({
    counts: countsByStatus(assignee),
    review: listUnreviewed().length,
    questions: listOpenQuestions().length,
    stale: staleTasks().length,
  });
}

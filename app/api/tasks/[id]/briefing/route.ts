import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { buildBriefing } from "@/lib/briefing";

type Params = { params: Promise<{ id: string }> };

/** タスク1件の完全な作業指示書(Markdown)。AIセッションに丸ごと渡せる */
export async function GET(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await params;
  const briefing = buildBriefing(id);
  if (!briefing) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ taskId: briefing.task.id, markdown: briefing.markdown });
}

import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { knownAiSessions } from "@/lib/tasks";

/** 担当に選べるAIセッション(タスク詳細の「担当」の選択肢) */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({ sessions: knownAiSessions() });
}

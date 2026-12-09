import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { draftsForTask } from "@/lib/clone/drafts";

export const dynamic = "force-dynamic";

/**
 * GET ?task=<id>: そのタスクの、クローンの答えの下書き(#1261 の段2)。人間が選ぶ前の物だけ。人間だけ(AI の鍵は 403)。
 * タスクの窓の報告の欄が読む(質問の下書きは /api/questions に添えてある)
 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "クローンの下書きは、人間だけが読みます" }, { status: 403 });
  const task = req.nextUrl.searchParams.get("task") ?? "";
  if (!task || task.length > 100) return NextResponse.json({ error: "task を渡してください" }, { status: 400 });
  return NextResponse.json(draftsForTask(task));
}

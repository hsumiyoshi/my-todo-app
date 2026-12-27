import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { ValidationError } from "@/lib/tasks";
import { closeMerged, reopenMerged, applyTitleIdea } from "@/lib/tidy";

export const dynamic = "force-dynamic";

/**
 * 報告に付いた「題名の案」と「合流した元のタスク」を使う(#1743)。人間の画面だけ。
 * { action: "title", title } 題名の案に直す / { action: "close", ids } まとめて完了にする / { action: "reopen", ids } 元に戻す
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "人間の画面だけでできます" }, { status: 403 });
  const { id } = await params;
  const body = (await req.json().catch(() => null)) as { action?: unknown; title?: unknown; ids?: unknown } | null;
  try {
    if (body?.action === "title") return NextResponse.json({ task: applyTitleIdea(id, body.title, actor) });
    if (body?.action === "close") return NextResponse.json({ closed: closeMerged(id, body.ids, actor) });
    if (body?.action === "reopen") return NextResponse.json({ reopened: reopenMerged(id, body.ids, actor) });
    return NextResponse.json({ error: "action は title・close・reopen のどれかで渡してください" }, { status: 400 });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

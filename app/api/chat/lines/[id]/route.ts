import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { ValidationError } from "@/lib/tasks";
import { taskFromLine } from "@/lib/chat/store";

/**
 * 受付のチャット(#1156)で、人間の発言を1回押してタスクにする(受付を待たない)。人間だけ。
 * 1行目は追加の欄と同じ記法で読む。押し直しても、同じタスクを返す
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "発言の番号が違います" }, { status: 400 });
  try {
    return NextResponse.json({ task: taskFromLine(id) });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

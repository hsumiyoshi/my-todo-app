import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { ValidationError } from "@/lib/tasks";
import { dismissProposal, taskFromProposal } from "@/lib/chat/store";

/**
 * 受付の札(#1156)を、タスクにする({ action: "task" })か外す({ action: "dismiss" })。人間だけ。
 * タスクにした札を押し直しても、同じタスクを返す
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "札の番号が違います" }, { status: 400 });
  const body = (await req.json().catch(() => null)) as { action?: unknown } | null;
  try {
    if (body?.action === "task") return NextResponse.json({ task: taskFromProposal(id) });
    if (body?.action === "dismiss") {
      dismissProposal(id);
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ error: "action は task か dismiss です" }, { status: 400 });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { reviewTask, ValidationError } from "@/lib/tasks";

type Params = { params: Promise<{ id: string }> };

/**
 * AIの報告への判断: { action: "approve" | "reject" | "withdraw" | "takeover" | "undo", reason?: string }。
 * approve=完了にする / reject=続けて依頼する / withdraw=取り下げる / takeover=自分で続ける(#279) /
 * undo=直前の完了にする・取り下げる・自分で続けるの取り消し
 */
export async function POST(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await params;
  const body = await req.json().catch(() => null);
  if (!body || !["approve", "reject", "withdraw", "takeover", "undo"].includes(body.action)) {
    return NextResponse.json({ error: "action must be approve, reject, withdraw, takeover or undo" }, { status: 400 });
  }
  try {
    const task = reviewTask(id, body.action, body.reason, actor);
    if (!task) return NextResponse.json({ error: "not found" }, { status: 404 });
    return NextResponse.json({ task });
  } catch (err) {
    if (err instanceof ValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    throw err;
  }
}

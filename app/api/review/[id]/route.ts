import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { reviewTask, ValidationError } from "@/lib/tasks";

type Params = { params: Promise<{ id: string }> };

/** 検収: { action: "approve" | "reject" | "undo", reason?: string }。undo は人間の承認の取り消し */
export async function POST(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await params;
  const body = await req.json().catch(() => null);
  if (!body || !["approve", "reject", "undo"].includes(body.action)) {
    return NextResponse.json({ error: "action must be approve, reject or undo" }, { status: 400 });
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

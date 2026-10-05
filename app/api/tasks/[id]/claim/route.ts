import { NextRequest, NextResponse } from "next/server";
import { anonymousWriteError, authenticateApi } from "@/lib/auth";
import { claimTask, ValidationError } from "@/lib/tasks";

type Params = { params: Promise<{ id: string }> };

/** 作業占有の宣言(stdio版MCP等のREST経由クライアント用) */
export async function POST(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const anonymous = anonymousWriteError(actor);
  if (anonymous) return NextResponse.json({ error: anonymous }, { status: 400 });
  const { id } = await params;
  try {
    const result = claimTask(id, actor);
    if (!result.ok && result.heldBy) {
      return NextResponse.json(
        { claimed: false, heldBy: result.heldBy, error: "claimed by another session" },
        { status: 409 }
      );
    }
    if (!result.ok) return NextResponse.json({ error: "not found" }, { status: 404 });
    return NextResponse.json({ claimed: true, task: result.task });
  } catch (err) {
    if (err instanceof ValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    throw err;
  }
}

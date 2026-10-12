import { NextRequest, NextResponse } from "next/server";
import { anonymousWriteError, authenticateApi } from "@/lib/auth";
import { recordReferenceUse } from "@/lib/reference";
import { ValidationError } from "@/lib/tasks";

/** 型を当てた記録を残す。{ scene, pattern, taskId? } */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const anonymous = anonymousWriteError(actor);
  if (anonymous) return NextResponse.json({ error: anonymous }, { status: 400 });
  const body = await req.json().catch(() => null);
  if (typeof body?.scene !== "number" || typeof body?.pattern !== "string") {
    return NextResponse.json({ error: "scene(数)と pattern(文字)を渡してください" }, { status: 400 });
  }
  const taskId = typeof body.taskId === "string" && body.taskId ? body.taskId : null;
  try {
    return NextResponse.json(recordReferenceUse(body.scene, body.pattern, taskId, actor), { status: 201 });
  } catch (err) {
    if (err instanceof ValidationError) return NextResponse.json({ error: err.message }, { status: 400 });
    throw err;
  }
}

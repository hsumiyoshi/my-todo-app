import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { deleteTask, getChildren, getTask, getTaskActivity, revertStatus, updateTask, ValidationError } from "@/lib/tasks";

type Params = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { id } = await params;
  const task = getTask(id);
  if (!task) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ task, activity: getTaskActivity(id), children: getChildren(id) });
}

export async function PATCH(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { id } = await params;
  const body = await req.json().catch(() => null);
  if (!body) return NextResponse.json({ error: "invalid json body" }, { status: 400 });

  try {
    // { revert: true } はステータスを直前の状態へ戻す(完了の取り消し等)
    if (body.revert === true) {
      const reverted = revertStatus(id, actor);
      if (!reverted) return NextResponse.json({ error: "not found" }, { status: 404 });
      return NextResponse.json({ task: reverted });
    }
    const task = updateTask(id, body, actor);
    if (!task) return NextResponse.json({ error: "not found" }, { status: 404 });
    return NextResponse.json({ task });
  } catch (err) {
    if (err instanceof ValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    throw err;
  }
}

export async function DELETE(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { id } = await params;
  if (!deleteTask(id, actor)) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}

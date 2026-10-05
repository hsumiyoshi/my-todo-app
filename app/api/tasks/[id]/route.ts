import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { addComment, deleteTask, getChildren, getTask, getTaskActivity, revertStatus, updateTask, ValidationError } from "@/lib/tasks";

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
    // AIの完了は報告必須(検収者は受け入れ条件と報告を見比べて判断する)。MCPの complete_task と同じ扱い
    // note: 更新と同時に残す定型の記録(📅 予定に合わせて締切を変更 など)。
    // 画面のタイマーで後から送ると、iOS が PWA を裏で止めた時に記録が欠ける
    const { report, note, ...patch } = body as Record<string, unknown>;
    const existing = getTask(id);
    if (!existing) return NextResponse.json({ error: "not found" }, { status: 404 });
    const aiCompleting =
      actor.startsWith("ai:") && patch.status === "done" && existing.status !== "done";
    const reportText = typeof report === "string" ? report.trim() : "";
    if (aiCompleting && !reportText) {
      return NextResponse.json(
        {
          error:
            "report is required when an AI completes a task: 何をしたか・受け入れ条件を満たした根拠を report に書いてください",
        },
        { status: 400 }
      );
    }
    const task = updateTask(id, patch, actor);
    if (!task) return NextResponse.json({ error: "not found" }, { status: 404 });
    if (aiCompleting) addComment(id, `✅ 完了報告\n${reportText}`, actor, "report");
    if (typeof note === "string" && note.trim()) addComment(id, note.trim().slice(0, 500), actor, "note");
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

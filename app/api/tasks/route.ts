import { NextRequest, NextResponse } from "next/server";
import { anonymousWriteError, authenticateApi } from "@/lib/auth";
import { parseQuickInput } from "@/lib/quickparse";
import {
  createTask,
  findTaskByClientId,
  listTasks,
  todayStr,
  ValidationError,
  type TaskFilters,
  type ViewName,
} from "@/lib/tasks";

export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const params = req.nextUrl.searchParams;
  const view = params.get("view");
  const date = params.get("date");
  const filters: TaskFilters = {
    view:
      view && ["today", "inbox", "due", "timeline", "horizon"].includes(view)
        ? (view as ViewName)
        : undefined,
    date: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : undefined,
    statuses: params.get("status")?.split(",").filter(Boolean),
    tag: params.get("tag") ?? undefined,
    project: params.get("project") ?? undefined,
    assigneeType: params.get("assignee_type") ?? undefined,
    q: params.get("q") ?? undefined,
  };
  return NextResponse.json({ tasks: listTasks(filters) });
}

export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const anonymous = anonymousWriteError(actor);
  if (anonymous) return NextResponse.json({ error: anonymous }, { status: 400 });

  const body = await req.json().catch(() => null);
  if (!body) return NextResponse.json({ error: "invalid json body" }, { status: 400 });

  try {
    // 端末が付けた識別子が同じなら、作り直さずに前に作った物を返す(再送で二重に作らない)
    const clientId = typeof body.clientId === "string" ? body.clientId : undefined;
    if (clientId) {
      const prior = findTaskByClientId(clientId);
      if (prior) return NextResponse.json({ task: prior }, { status: 200 });
    }
    // { quick: "買い物 #home due:tomorrow" } 形式は簡易記法として解釈する
    if (typeof body.quick === "string") {
      const parsed = parseQuickInput(body.quick, todayStr());
      const task = createTask(
        {
          title: parsed.title,
          tags: parsed.tags,
          dueDate: parsed.dueDate,
          scheduledDate: parsed.scheduledDate,
          project: parsed.project,
          // 置き場の優先順: 追加UIでの選択(body.status) > @ai か日付付きなら Todo > Inbox
          status:
            (typeof body.status === "string" && body.status ? body.status : undefined) ??
            // @ai はワークオーダー、日付付きは「やると決めた物」なので、どちらもTodoに直行させる
            (parsed.assigneeType === "ai" || parsed.scheduledDate || parsed.dueDate ? "todo" : undefined),
          assigneeType: parsed.assigneeType,
          priority: parsed.priority,
          acceptance: parsed.acceptance,
          recur: parsed.recur,
          // 追加先が他者待ちの時の待ち相手(追加の画面で聞く)
          waitingFor: typeof body.waitingFor === "string" ? body.waitingFor : undefined,
        },
        actor,
        { clientId }
      );
      return NextResponse.json({ task }, { status: 201 });
    }
    const { clientId: _clientId, ...input } = body;
    void _clientId;
    const task = createTask(input, actor, { clientId });
    return NextResponse.json({ task }, { status: 201 });
  } catch (err) {
    if (err instanceof ValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    throw err;
  }
}

import { NextRequest, NextResponse } from "next/server";
import { anonymousWriteError, authenticateApi } from "@/lib/auth";
import { parseQuickInput } from "@/lib/quickparse";
import { getAiAliases } from "@/lib/aliases";
import { withBlockedBy } from "@/lib/deps";
import {
  createTask,
  findTaskByClientId,
  listTasks,
  todayStr,
  ValidationError,
  type TaskFilters,
  type TaskInput,
  type ViewName,
} from "@/lib/tasks";

export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const params = req.nextUrl.searchParams;
  // 端末が付けた識別子で探す(打ち切ったサブタスクの追加が届いたかを、題名でなく識別子で確かめる)
  const clientId = params.get("clientId");
  if (clientId) {
    const found = findTaskByClientId(clientId);
    return NextResponse.json({ tasks: found ? [found] : [] });
  }
  const view = params.get("view");
  const date = params.get("date");
  const filters: TaskFilters = {
    view:
      view && ["today", "inbox", "due", "timeline", "horizon", "calendar"].includes(view)
        ? (view as ViewName)
        : undefined,
    date: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : undefined,
    ...calendarRange(params.get("from"), params.get("to")),
    statuses: params.get("status")?.split(",").filter(Boolean),
    tag: params.get("tag") ?? undefined,
    project: params.get("project") ?? undefined,
    assigneeType: params.get("assignee_type") ?? undefined,
    q: params.get("q") ?? undefined,
  };
  // 終わっていない前提がある物には、その番号を添える(一覧の「前提待ち #22」)
  return NextResponse.json({ tasks: withBlockedBy(listTasks(filters)) });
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
      const parsed = parseQuickInput(body.quick, todayStr(), getAiAliases());
      // quick と一緒に渡した欄(説明・リンク・名指しなど)も生かす。記法で決まる欄だけ記法を優先する
      const { quick: _q, clientId: _c, preferFields: preferRaw, ...extra } = body as Record<string, unknown>;
      void _q;
      void _c;
      const more = extra as Partial<TaskInput>;
      // 追加の画面で、記法を読んだ後に日時を選び直した時は、選んだ日時を記法より優先する
      const preferFields = preferRaw === true;
      const pick = <T,>(fromText: T | undefined, fromField: T | undefined) =>
        preferFields && fromField !== undefined ? fromField : (fromText ?? fromField);
      const task = createTask(
        {
          ...more,
          title: parsed.title,
          tags: [...parsed.tags, ...(Array.isArray(more.tags) ? more.tags : [])],
          dueDate: parsed.dueDate ?? more.dueDate,
          scheduledDate: pick(parsed.scheduledDate, more.scheduledDate),
          // 置き場の優先順: 追加UIでの選択(body.status) > @ai か日付付きなら Todo > Inbox
          status:
            (typeof body.status === "string" && body.status ? body.status : undefined) ??
            // @ai はワークオーダー、日付付きは「やると決めた物」なので、どちらもTodoに直行させる
            (parsed.assigneeType === "ai" || parsed.scheduledDate || parsed.dueDate ? "todo" : undefined),
          assigneeType: parsed.assigneeType ?? more.assigneeType,
          // `@事業` などの呼び名で書いた名指しは、記法を優先する
          assigneeId: parsed.assigneeId ?? more.assigneeId,
          priority: parsed.priority ?? more.priority,
          acceptance: parsed.acceptance ?? more.acceptance,
          recur: parsed.recur ?? more.recur,
          // `明日15:00 30分` などの時刻は時間枠と見積りにする
          timeBlockStart: pick(parsed.timeBlockStart, more.timeBlockStart),
          timeBlockEnd: preferFields && more.timeBlockStart ? more.timeBlockEnd : parsed.timeBlockStart ? parsed.timeBlockEnd : more.timeBlockEnd,
          estimateMin: pick(parsed.estimateMin, more.estimateMin),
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

/** カレンダーの期間。日付の形で、from <= to、最長 62 日(月表示の6週)に限る */
function calendarRange(from: string | null, to: string | null): { from?: string; to?: string } {
  const ok = (v: string | null): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);
  if (!ok(from) || !ok(to) || from > to) return {};
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
  return days <= 62 ? { from, to } : {};
}

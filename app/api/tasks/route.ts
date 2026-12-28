import { NextRequest, NextResponse } from "next/server";
import { anonymousWriteError, authenticateApi } from "@/lib/auth";
import { parseQuickInput } from "@/lib/quickparse";
import { getAiAliases } from "@/lib/aliases";
import { withBlockedBy, withWaiting } from "@/lib/deps";
import { withWaitDays } from "@/lib/todayCands";
import { maskNight } from "@/lib/night";
import { addAttachments, attachmentNote, typedImages } from "@/lib/attachments";
import { readPhotoForm } from "@/lib/photoForm";
import {
  createTask,
  findTaskByClientId,
  listTasks,
  projectRecurrences,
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
    // 完了・Archive の一覧の件数(#457)。数でなければ全件
    limit: listLimit(params.get("limit")),
  };
  // 終わっていない前提がある物には、その番号を添える(一覧の「前提待ち #22」)。
  // ほかを待たせている物には、その件数を添える(「タスク一覧」のやる順。#644)
  // 相手を待っている物には、待っている日数を添える(#1781)
  const all = withWaitDays(withWaiting(withBlockedBy(listTasks(filters))));
  // 夜の間に来た質問の文は、人間の一覧の行に出さない(#1748)
  const list = actor === "human" ? maskNight(all) : all;
  // タイムラインの日・週・月には、繰り返しのまだ作られていない先の回も添える(#473。点線で出す)
  const span =
    filters.view === "calendar" && filters.from && filters.to
      ? { from: filters.from, to: filters.to }
      : filters.view === "timeline"
        ? { from: filters.date ?? todayStr(), to: filters.date ?? todayStr() }
        : null;
  if (span) return NextResponse.json({ tasks: list, projected: projectRecurrences(span.from, span.to) });
  return NextResponse.json({ tasks: list });
}

export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const anonymous = anonymousWriteError(actor);
  if (anonymous) return NextResponse.json({ error: anonymous }, { status: 400 });

  // 頼む欄に写真を添えた時は multipart で届く(#427)。本文の欄は task に JSON で入る
  const photoForm = await readPhotoForm(req).catch(() => undefined);
  if (photoForm === undefined) return NextResponse.json({ error: "写真を multipart/form-data で送ってください" }, { status: 400 });
  const images = photoForm?.images ?? [];
  // 写真を添えるのは人間だけ(写真の取り込みと同じ。AIが作ると、人間が撮っていない物が並ぶ)
  if (images.length > 0 && actor !== "human") return NextResponse.json({ error: "写真は人間が添えます" }, { status: 403 });
  const body = photoForm ? (() => { try { return JSON.parse(String(photoForm.form.get("task") ?? "")); } catch { return null; } })() : await req.json().catch(() => null);
  if (!body) return NextResponse.json({ error: "invalid json body" }, { status: 400 });

  try {
    // 端末が付けた識別子が同じなら、作り直さずに前に作った物を返す(再送で二重に作らない)
    const clientId = typeof body.clientId === "string" ? body.clientId : undefined;
    if (clientId) {
      const prior = findTaskByClientId(clientId);
      if (prior) return NextResponse.json({ task: prior }, { status: 200 });
    }
    if (images.length > 0) {
      // 写真を先に確かめる(作った後に断ると、写真の無い依頼だけが残る)。AIへは説明の末尾で知らせる
      typedImages(images);
      body.description = [typeof body.description === "string" ? body.description : "", attachmentNote(images.length, 1)].filter(Boolean).join("\n\n");
    }
    const withPhotos = (task: { id: string }) => {
      if (images.length > 0) addAttachments(task.id, images, actor);
      return task;
    };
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
          // 置き場の優先順: 追加UIでの選択(body.status) > 人間の起票・@ai・日付付きなら Todo > Inbox
          status:
            (typeof body.status === "string" && body.status ? body.status : undefined) ??
            // @ai はワークオーダー、日付付きは「やると決めた物」なので、どちらもTodoに直行させる。
            // 人間が自分で書いた物も Todo から始める(#1484。人間は「デフォルトを inbox ではなく todo にして欲しい」と書いた)
            (actor === "human" || parsed.assigneeType === "ai" || parsed.scheduledDate || parsed.dueDate ? "todo" : undefined),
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
      return NextResponse.json({ task: withPhotos(task) }, { status: 201 });
    }
    const { clientId: _clientId, ...input } = body;
    void _clientId;
    const task = createTask(input, actor, { clientId });
    return NextResponse.json({ task: withPhotos(task) }, { status: 201 });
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

/** 1〜1000 の件数。それ以外は絞らない */
function listLimit(v: string | null): number | undefined {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 1000 ? n : undefined;
}

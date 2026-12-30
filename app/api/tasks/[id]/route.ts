import { NextRequest, NextResponse } from "next/server";
import { anonymousWriteError, authenticateApi } from "@/lib/auth";
import { addNote, assertText, completeTask, deleteTask, getChildren, getTask, getTaskActivity, revertStatus, updateTask, ValidationError, type TaskInput } from "@/lib/tasks";

import { dependentsOf, prerequisitesOf } from "@/lib/deps";
import { prepReports } from "@/lib/prep";
import { setPinned } from "@/lib/pins";
import { setVoiceMark, voiceKind } from "@/lib/voiceMark";
import { setToday, toggleTodayNo } from "@/lib/todayMark";
import { pathsOfTask } from "@/lib/paths";
import { purposeLine } from "@/lib/purpose";
import { askedInFull } from "@/lib/questions";
import { filesForPage } from "@/lib/files";
import { sendInfo } from "@/lib/reach";
import { parseDecided, parseDecisions, parsePurpose } from "@/lib/reportDecisions";
import { parseTidy, tidyForTask } from "@/lib/tidy";

type Params = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { id } = await params;
  const task = getTask(id);
  if (!task) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({
    task,
    activity: getTaskActivity(id),
    children: getChildren(id),
    deps: { prerequisites: prerequisitesOf(id), dependents: dependentsOf(id) },
    // 先に頼んだ下調べと、その報告(#458)
    prep: prepReports(id),
    // 何のためのタスクか(#1625)。計画の目的・AI が書いた1行・親の題名から選ぶ
    purposeLine: purposeLine(task),
    // なぜ今これをやっているかの話(#1757)
    paths: pathsOfTask(task.seq),
    // 答えた長い質問の全文(#1785)。答えのコメントには、頭だけが残っている
    asked: askedInFull(id),
    // 報告に付いた、題名の案と、合流した元のタスク(#1743)
    tidy: tidyForTask(task),
    // 「声で話す」の印(#1852)が、今の質問か報告に効いているか
    voice: !!voiceKind(task),
    // 「AI に送る」の送り先の初めの値と、返事待ちの印(#1792)。人間の画面だけが使う
    ...(actor === "human" ? { send: sendInfo(task) } : {}),
    // 添えたファイルの、名前・種類・大きさ(#1794)。中身は /api/files/<id>
    files: filesForPage(id),
  });
}

export async function PATCH(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const anonymous = anonymousWriteError(actor);
  if (anonymous) return NextResponse.json({ error: anonymous }, { status: 400 });

  const { id } = await params;
  const body = await req.json().catch(() => null);
  if (!body) return NextResponse.json({ error: "invalid json body" }, { status: 400 });

  try {
    // { revert: true } はステータスを直前の状態へ戻す(完了の取り消し等)
    if (body.revert === true) {
      const reverted = revertStatus(id, actor, typeof body.from === "string" ? body.from : undefined);
      if (!reverted) return NextResponse.json({ error: "not found" }, { status: 404 });
      return NextResponse.json({ task: reverted });
    }
    // note: 更新と同時に残す定型の記録(📅 予定に合わせて締切を変更 など)。
    // 画面のタイマーで後から送ると、iOS が PWA を裏で止めた時に記録が欠ける
    // decisions・purpose は、AI の報告に付ける「決める事」と「何のため」(#1625)。title_idea・merged_from は、題名の案と合流した元のタスク(#1743)。
    // MCP の complete_task と同じ形で受ける
    const { report, note, noteKey, pinned, voice, today, todayNo, decisions, purpose, title_idea, merged_from, decided, ...patch } = body as Record<string, unknown>;
    // 今日やる(#1477)。旗は { today: true|false }、番号の丸は { todayNo: "toggle" }。ピンと同じく更新に数えない。付け外しは人間だけ
    if (today !== undefined || todayNo !== undefined) {
      if (today !== undefined && typeof today !== "boolean") return NextResponse.json({ error: "today は true か false で送ってください" }, { status: 400 });
      if (todayNo !== undefined && todayNo !== "toggle") return NextResponse.json({ error: "todayNo は \"toggle\" で送ってください" }, { status: 400 });
      if (actor !== "human") return NextResponse.json({ error: "今日やるの旗と番号は、人間だけが付け外しできます" }, { status: 403 });
      let marked = today !== undefined ? setToday(id, today as boolean, actor) : null;
      if (todayNo !== undefined) marked = toggleTodayNo(id, actor);
      if (!marked) return NextResponse.json({ error: "not found" }, { status: 404 });
      if (Object.keys(patch).length === 0 && pinned === undefined && voice === undefined) return NextResponse.json({ task: marked });
    }
    // ピン留め(#705)。タスクの更新とは別に持つ(更新日時も履歴も動かさない)。付け外しは人間だけ
    if (pinned !== undefined) {
      if (typeof pinned !== "boolean") return NextResponse.json({ error: "pinned は true か false で送ってください" }, { status: 400 });
      if (actor !== "human") return NextResponse.json({ error: "ピン留めは、人間だけが付け外しできます" }, { status: 403 });
      const pinnedTask = setPinned(id, pinned, actor);
      if (!pinnedTask) return NextResponse.json({ error: "not found" }, { status: 404 });
      if (Object.keys(patch).length === 0 && voice === undefined) return NextResponse.json({ task: pinnedTask });
    }
    // 「声で話す」の印(#1852)。ピンと同じく更新に数えない。付け外しは人間だけ
    if (voice !== undefined) {
      if (typeof voice !== "boolean") return NextResponse.json({ error: "voice は true か false で送ってください" }, { status: 400 });
      if (actor !== "human") return NextResponse.json({ error: "「声で話す」の印は、人間だけが付け外しできます" }, { status: 403 });
      const voiced = setVoiceMark(id, voice, actor);
      if (!voiced) return NextResponse.json({ error: "not found" }, { status: 404 });
      if (Object.keys(patch).length === 0) return NextResponse.json({ task: voiced, voice });
    }
    const existing = getTask(id);
    if (!existing) return NextResponse.json({ error: "not found" }, { status: 404 });
    // AIの完了は報告必須(人間は受け入れ条件と報告を見比べて、完了にするか選ぶ)。MCP の complete_task と同じ関数を通す
    if (actor.startsWith("ai:") && patch.status === "done" && existing.status !== "done") {
      const { status: _status, actualMin, ...rest } = patch;
      void _status;
      // 報告が無ければ何も変えずに拒否する(他の項目だけ先に書き換わらないように、先に確かめる)
      assertText(report, "report", 20_000);
      const asked = parseDecisions(decisions);
      if ("error" in asked) return NextResponse.json({ error: asked.error }, { status: 400 });
      const why = parsePurpose(purpose);
      if ("error" in why) return NextResponse.json({ error: why.error }, { status: 400 });
      const tidy = parseTidy(id, { title_idea, merged_from });
      if ("error" in tidy) return NextResponse.json({ error: tidy.error }, { status: 400 });
      const settled = parseDecided(decided);
      if ("error" in settled) return NextResponse.json({ error: settled.error }, { status: 400 });
      // 他の欄も完了と1回の更新で書く。先に書くと、完了が拒否された時に他の欄だけ書き換わって残った
      const result = completeTask(id, report, actor, {
        actualMin: typeof actualMin === "number" ? actualMin : undefined,
        fields: { ...(tidy.rename ? { title: tidy.rename } : {}), ...(rest as Partial<TaskInput>) },
        tidy: tidy.tidy,
        decided: settled.decided,
        decisions: asked.decisions,
        purpose: why.purpose,
      });
      if (!result) return NextResponse.json({ error: "not found" }, { status: 404 });
      // 完了と一緒に送った定型の記録も残す
      if (typeof note === "string" && note.trim()) {
        addNote(id, note.trim().slice(0, 500), actor, typeof noteKey === "string" && /^[A-Za-z0-9-]{1,64}$/.test(noteKey) ? noteKey : undefined);
      }
      return NextResponse.json({
        task: result.task,
        ...(result.unreadHumanComment ? { unreadHumanComment: result.unreadHumanComment } : {}),
        ...(result.humanChangedFields ? { humanChangedFields: result.humanChangedFields } : {}),
      });
    }
    const task = updateTask(id, patch, actor);
    if (!task) return NextResponse.json({ error: "not found" }, { status: 404 });
    // 何も変わらなかった更新には、理由の記録(📅 など)も付けない
    const changed = Object.keys(patch).some(
      (k) => JSON.stringify((existing as unknown as Record<string, unknown>)[k] ?? null) !== JSON.stringify((task as unknown as Record<string, unknown>)[k] ?? null)
    );
    if (changed && typeof note === "string" && note.trim()) addNote(id, note.trim().slice(0, 500), actor, typeof noteKey === "string" && /^[A-Za-z0-9-]{1,64}$/.test(noteKey) ? noteKey : undefined);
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
  const anonymous = anonymousWriteError(actor);
  if (anonymous) return NextResponse.json({ error: anonymous }, { status: 400 });

  const { id } = await params;
  try {
    if (!deleteTask(id, actor)) {
      return NextResponse.json({ error: "not found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    // 台帳が断った理由をそのまま返す(500 にしない。MCP の delete_task と同じ)
    if (err instanceof ValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    throw err;
  }
}

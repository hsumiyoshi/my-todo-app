import { NextRequest, NextResponse } from "next/server";
import { anonymousWriteError, authenticateApi } from "@/lib/auth";
import { ValidationError } from "@/lib/tasks";
import { clearTodayNos, pickToday, requestTodayPrep, setTodayNote, setTodayStatus, todayTasks } from "@/lib/todayMark";
import { skipCand, todayCands } from "@/lib/todayCands";
import { todayKey } from "@/lib/todayMarkRules";
import { getFrameSettings } from "@/lib/frames";
import { dailySeries, setDailySeries } from "@/lib/dailyMark";

/**
 * 今日やる(#1477)。ホームの「今日やる」と、ほかの画面の上の1行が読む。
 * 済んだ物も返す(何件済んだかを出すため)。人間の画面だけが使う(AI は get_task で旗と番号を読める)。
 * 各タスクに分野(todayTheme)を添え、分野の名前(themes)も返す(#1483)。
 * daily は、毎日の物の名前と、自動で旗を立てるか(#1783)。
 * cands は、今日やるの候補(#1781)。20時から朝4時までは null
 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "今日やるの一覧は、人間の画面だけが読みます" }, { status: 403 });
  const now = new Date();
  // themes: 分野の名前(#1483)。各タスクの todayTheme は、この id のどれか(分野が決まらない物は null)
  const themes = getFrameSettings().categories.map((c) => ({ id: c.id, name: c.name }));
  return NextResponse.json({ date: todayKey(now), tasks: todayTasks(now), themes, daily: dailySeries(now), cands: todayCands(now) });
}

/**
 * { clearNumbers: true } で、その日の番号を全部外す(旗は残す)。
 * { note: { id, text } } で今日やりたい事を書く(メモだけ。空で消す。#1478)。
 * { prep: { id, text, assigneeId? } } で今日やりたい事を書き、AI に今日の準備を頼む(下調べ #458 の子タスク)。
 * { status: { id, text } } で今日の現況を書く(上書き。空で消す。#1531)。AI は MCP の add_comment・complete_task の today_status で書く。
 * { daily: { name, on } } で、毎日の物に自動で旗を立てるかを、名前ごとに変える(#1783)。
 * { pick: { id } } で、候補(#1781)を今日やるに入れる。{ skip: { id, on } } で、候補をきょうは出さない・戻す
 */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const anonymous = anonymousWriteError(actor);
  if (anonymous) return NextResponse.json({ error: anonymous }, { status: 400 });
  if (actor !== "human") return NextResponse.json({ error: "今日やるの旗と番号は、人間だけが付け外しできます" }, { status: 403 });
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const target = (v: unknown) => (v && typeof v === "object" && typeof (v as { id?: unknown }).id === "string" ? (v as { id: string; text?: unknown; assigneeId?: unknown }) : null);
  try {
    if (body?.clearNumbers === true) return NextResponse.json({ cleared: clearTodayNos(actor) });
    const daily = body?.daily as { name?: unknown; on?: unknown } | undefined;
    if (daily && typeof daily.name === "string" && daily.name.trim() && typeof daily.on === "boolean") {
      return NextResponse.json({ daily: setDailySeries(daily.name.trim().slice(0, 200), daily.on) });
    }
    const pick = target(body?.pick);
    if (pick) {
      const task = pickToday(pick.id, actor);
      return task ? NextResponse.json({ task }) : NextResponse.json({ error: "not found" }, { status: 404 });
    }
    const skip = target(body?.skip);
    if (skip) {
      return skipCand(skip.id, (skip as { on?: unknown }).on !== false, actor) ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "not found" }, { status: 404 });
    }
    const note = target(body?.note);
    if (note) {
      const task = setTodayNote(note.id, note.text, actor);
      return task ? NextResponse.json({ task }) : NextResponse.json({ error: "not found" }, { status: 404 });
    }
    const status = target(body?.status);
    if (status) {
      const task = setTodayStatus(status.id, status.text, actor);
      return task ? NextResponse.json({ task }) : NextResponse.json({ error: "not found" }, { status: 404 });
    }
    const prep = target(body?.prep);
    if (prep) {
      if (prep.assigneeId !== undefined && typeof prep.assigneeId !== "string") return NextResponse.json({ error: "assigneeId は文字で送ってください" }, { status: 400 });
      const res = requestTodayPrep(prep.id, prep.text, actor, prep.assigneeId as string | undefined);
      return res ? NextResponse.json(res, { status: res.created ? 201 : 200 }) : NextResponse.json({ error: "not found" }, { status: 404 });
    }
    return NextResponse.json({ error: "clearNumbers・note・status・prep・daily・pick・skip のどれかを送ってください" }, { status: 400 });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { addNote, answerAsk, answerDraft, milePlans, planMiles, undoAnswer, weekView } from "@/lib/milestones";
import { ValidationError } from "@/lib/tasks";

export const dynamic = "force-dynamic";

function humanOnly(req: NextRequest): NextResponse | null {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return actor === "human" ? null : NextResponse.json({ error: "人間の画面だけで使えます。AI は set_plan_milestones で節目の案を書いてください" }, { status: 403 });
}

/** 計画の節目(#1776)。今週の目標のカードの中身。`?plan=計画のキー` の時は、その計画の日程と節目の案(窓に出す物) */
export async function GET(req: NextRequest) {
  const no = humanOnly(req);
  if (no) return no;
  const key = req.nextUrl.searchParams.get("plan");
  if (key === null) return NextResponse.json(weekView());
  // 空の時は、日程を見られる最初の計画
  const list = milePlans();
  const plan = planMiles(key || (list[0]?.key ?? ""));
  return plan ? NextResponse.json({ plan, list }) : NextResponse.json({ error: "この計画は、もう走っていません", list }, { status: 404 });
}

/**
 * 答える。決めるのは人間だけ。
 * - { draft: { plan, ok, note? } } 節目の案に答える
 * - { ask: { plan, mile, ok, to?, note? } } 日を直す案に答える(to は、画面に出ていた新しい日)
 * - { note: { answer, text } } 「違う」に訳を書き足す
 * - { undo: { answer } } 答えを元に戻す
 */
export async function POST(req: NextRequest) {
  const no = humanOnly(req);
  if (no) return no;
  const b = (await req.json().catch(() => null)) as {
    draft?: { plan?: unknown; ok?: unknown; note?: unknown };
    ask?: { plan?: unknown; mile?: unknown; ok?: unknown; to?: unknown; note?: unknown };
    note?: { answer?: unknown; text?: unknown };
    undo?: { answer?: unknown };
  } | null;
  try {
    if (b?.draft) return NextResponse.json(answerDraft(String(b.draft.plan ?? ""), b.draft.ok === true, b.draft.note));
    if (b?.ask) return NextResponse.json(answerAsk(String(b.ask.plan ?? ""), String(b.ask.mile ?? ""), b.ask.ok === true, typeof b.ask.to === "string" ? b.ask.to : null, b.ask.note));
    if (b?.note) {
      addNote(Number(b.note.answer), b.note.text);
      return NextResponse.json({ ok: true });
    }
    if (b?.undo) return NextResponse.json(undoAnswer(Number(b.undo.answer)));
    return NextResponse.json({ error: "draft・ask・note・undo のどれかを送ってください" }, { status: 400 });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

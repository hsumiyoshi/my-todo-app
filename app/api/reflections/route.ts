import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { cleanAnswers, reflectionsFor, saveReflection, targetWeek } from "@/lib/reflections";
import { todayStr } from "@/lib/tasks";

export const dynamic = "force-dynamic";

/** 1回に受け取る大きさの上限(答え3つが上限いっぱいでも 10KB ほど) */
const MAX_CHARS = 16_000;

/**
 * 週次レビューで自分の言葉で書いた答え(#380。lib/reflections.ts)。
 * 自分で考えるための場所なので、読み書きできるのは人間の画面だけ。AIの鍵では断る
 */
function humanOnly(req: NextRequest): NextResponse | null {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "週次レビューの答えは人間の画面だけが読み書きできます" }, { status: 403 });
  return null;
}

export async function GET(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  return NextResponse.json(reflectionsFor(todayStr()));
}

export async function PUT(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const text = await req.text();
  if (text.length > MAX_CHARS) return NextResponse.json({ error: "too large" }, { status: 413 });
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "JSON が読めません" }, { status: 400 });
  }
  const answers = cleanAnswers(body);
  if (!answers) return NextResponse.json({ error: "答えは1つ1000字までの文字で送ってください" }, { status: 400 });
  const week = targetWeek(body?.week, todayStr());
  return NextResponse.json({ week, current: saveReflection(week, answers) });
}

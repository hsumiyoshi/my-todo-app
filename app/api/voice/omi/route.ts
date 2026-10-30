import { NextRequest, NextResponse } from "next/server";
import { receiveSegments, webhookKeyMatches } from "@/lib/voice/store";
import { ValidationError } from "@/lib/tasks";

export const dynamic = "force-dynamic";

/** 1回の送りの上限(バイト)。文字起こしの数秒分には十分に大きい */
const MAX_BODY = 1_000_000;

/**
 * Omi アプリの「文字起こしの即時送信」(webhook)の受け口(#398)。
 * Omi は見出し(ヘッダー)を付けられないので、URL の key で確かめる。鍵は /voice の画面(人間だけ)に出す。
 * 空の {} を返す(Omi は返事に message があると、それを通知にする)
 */
export async function POST(req: NextRequest) {
  if (!webhookKeyMatches(req.nextUrl.searchParams.get("key"))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const raw = await req.text();
  if (raw.length > MAX_BODY) return NextResponse.json({ error: "too large" }, { status: 413 });
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "JSON が読めません" }, { status: 400 });
  }
  try {
    receiveSegments(body);
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
  return NextResponse.json({});
}

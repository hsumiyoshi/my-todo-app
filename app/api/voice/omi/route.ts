import { NextRequest, NextResponse } from "next/server";
import { isOmiConversation, receiveOmiConversation, receiveSegments, webhookKeyMatches } from "@/lib/voice/store";
import { favorSoon } from "@/lib/favor/soon";
import { noteOmiEnd } from "@/lib/favor/talk";
import { ValidationError } from "@/lib/tasks";

export const dynamic = "force-dynamic";

/** 即時送信の1回の上限(バイト)。文字起こしの数秒分には十分に大きい */
const MAX_BODY = 1_000_000;
/** 会話ができた時の送り(#813)の上限。会話の全文を丸ごと付けてくるので、2時間の会話でも収まる大きさにした */
const MAX_CONVERSATION = 3_000_000;

/**
 * Omi アプリの送りの受け口。2つの送りを、同じ送り先で受ける(人間が Omi アプリに貼る送り先を1つにするため)
 * - 文字起こしの即時送信(Realtime transcript。#398): { segments, session_id }。話すそばから届く
 * - 会話ができた時の送り(Memory Creation Webhook。#813): { id, structured, transcript_segments, ... }。Omi が作った要約が入る
 * Omi は見出し(ヘッダー)を付けられないので、URL の key で確かめる。鍵は /voice の画面(人間だけ)に出す。
 * 空の {} を返す(Omi は返事に message があると、それを通知にする)
 */
export async function POST(req: NextRequest) {
  if (!webhookKeyMatches(req.nextUrl.searchParams.get("key"))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const raw = await req.text();
  const tooLarge = NextResponse.json({ error: "too large" }, { status: 413 });
  if (raw.length > MAX_CONVERSATION) return tooLarge;
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "JSON が読めません" }, { status: 400 });
  }
  const conversation = isOmiConversation(body);
  if (!conversation && raw.length > MAX_BODY) return tooLarge;
  try {
    if (conversation) {
      receiveOmiConversation(body);
      // ボタンで終えた会話は、「今の会話から拾って」の合図として受ける(#1826。設定を入れている間だけ)
      if (noteOmiEnd(body)) favorSoon();
    } else receiveSegments(body);
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
  return NextResponse.json({});
}

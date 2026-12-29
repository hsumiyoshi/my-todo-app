import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { ValidationError } from "@/lib/tasks";
import { tryHearing } from "@/lib/speech/hearing";
import { checkSpeechKey, clearSpeechKey, setSpeechKey, speechKeyInfo } from "@/lib/speech/settings";

export const dynamic = "force-dynamic";

/**
 * 声で話す(#1825)ための OpenAI の鍵を入れる({ key: "sk-..." })・外す({ key: null })。人間だけ。
 * 入れる前に、音の無い1秒を聞かせて、使えるかを確かめる。鍵が違う・許可が無い時は入れない。
 * 前払いの残りが無い・混んでいるなど、後で直る訳なら、鍵は入れて訳を伝える。鍵の文字は返さない
 */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { key?: unknown } | null;
  if (!body || !("key" in body)) return NextResponse.json({ error: "key を送ってください" }, { status: 400 });
  if (body.key === null) return NextResponse.json({ key: clearSpeechKey() });
  let raw: string;
  try {
    raw = checkSpeechKey(body.key);
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
  const tried = await tryHearing(raw);
  if (tried.refused) return NextResponse.json({ error: tried.why }, { status: 400 });
  setSpeechKey(raw);
  return NextResponse.json({ key: speechKeyInfo(), warning: tried.ok ? null : `鍵は入れました。ただ、まだ使えません: ${tried.why ?? "確かめられませんでした"}` });
}

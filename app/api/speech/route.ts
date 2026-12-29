import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { ValidationError } from "@/lib/tasks";
import { AUDIO_MAX_BYTES, hearSpeech, SpeechStoppedError } from "@/lib/speech/hearing";

export const dynamic = "force-dynamic";

/**
 * POST: 録った音を文にして返す(#1825)。本文は音そのもの、種類は Content-Type、長さ(ミリ秒)は ?ms=。人間の画面だけが使う。
 * 音は残さない。聞こえた文が空なら text は ""
 */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (Number(req.headers.get("content-length") ?? 0) > AUDIO_MAX_BYTES) return NextResponse.json({ error: "音が長すぎます。短く分けて話してください" }, { status: 413 });
  const data = Buffer.from(await req.arrayBuffer().catch(() => new ArrayBuffer(0)));
  try {
    return NextResponse.json(await hearSpeech({ data, mime: req.headers.get("content-type") ?? "" }, Number(req.nextUrl.searchParams.get("ms"))));
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    if (e instanceof SpeechStoppedError) return NextResponse.json({ error: e.message }, { status: 503 });
    throw e;
  }
}

import { NextRequest, NextResponse } from "next/server";
import { ValidationError } from "@/lib/tasks";
import { ingestKeyMatches, receive } from "@/lib/lifelog/store";

export const dynamic = "force-dynamic";

/** 1回の送りの上限(バイト)。Edge の拡張が1000件まとめても足りる */
const MAX_BODY = 2_000_000;

/**
 * 記録庫(#406)の受け口。iPhone のショートカットと Edge の拡張が、見出し X-Lifelog-Key に鍵を入れて送る。
 * 送り方は docs/LIFELOG.md。鍵は /lifelog の画面(人間だけ)に出す
 */
export async function POST(req: NextRequest) {
  if (!ingestKeyMatches(req.headers.get("x-lifelog-key"))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const raw = await req.text();
  if (raw.length > MAX_BODY) return NextResponse.json({ error: "too large" }, { status: 413 });
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "JSON が読めません" }, { status: 400 });
  }
  try {
    return NextResponse.json(receive(body));
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

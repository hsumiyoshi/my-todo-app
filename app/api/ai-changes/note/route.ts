import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { setAiChangeNote } from "@/lib/aiChanges";
import { ValidationError } from "@/lib/tasks";

/**
 * AI への一言(#1227)。{ key, text }(300字まで。空で消す)。
 * 一言は、その項目を書いた AI の覚え書きになり、AI は start_session(聞き取りAI は voice_pending)で読む。人間だけ
 */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "AI への一言を書くのは人間です" }, { status: 403 });
  const body = ((await req.json().catch(() => null)) ?? {}) as { key?: unknown; text?: unknown };
  try {
    const res = setAiChangeNote(body.key, body.text);
    if (!res) return NextResponse.json({ error: "not found" }, { status: 404 });
    return NextResponse.json(res);
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

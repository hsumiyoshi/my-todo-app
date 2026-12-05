import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { setResumeNote } from "@/lib/resumeNote";
import { ValidationError } from "@/lib/tasks";

type Params = { params: Promise<{ id: string }> };

/**
 * タスクのしおり(#1122 の B)を書く。{ text } の1行。空文字で消す。
 * 画面からは人間だけが書く(AI は MCP の set_resume_note で書く)
 */
export async function POST(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "AI は set_resume_note で書いてください" }, { status: 403 });
  const { id } = await params;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    const task = setResumeNote(id, body.text, actor);
    if (!task) return NextResponse.json({ error: "not found" }, { status: 404 });
    return NextResponse.json({ task });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

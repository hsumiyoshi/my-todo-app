import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { answerQuestion } from "@/lib/questions";
import { ValidationError } from "@/lib/tasks";

type Params = { params: Promise<{ id: string }> };

/** 回答: { answer } — 回答後、未回答が残っていなければタスクは自動でTodoへ */
export async function POST(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await params;
  const body = await req.json().catch(() => null);
  if (!body?.answer) {
    return NextResponse.json({ error: "answer is required" }, { status: 400 });
  }
  try {
    // 型は台帳で確かめる(String() で包むと、オブジェクトが "[object Object]" として回答になっていた)
    const result = answerQuestion(Number(id), body.answer, actor);
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof ValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    throw err;
  }
}

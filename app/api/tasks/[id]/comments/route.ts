import { NextRequest, NextResponse } from "next/server";
import { anonymousWriteError, authenticateApi } from "@/lib/auth";
import { addComment, addNote, archiveByFollowUp, ValidationError } from "@/lib/tasks";
import { answerViaCommentWithTask, questionsForTask } from "@/lib/questions";

const listOpenCount = (id: string) => questionsForTask(id).filter((q) => !q.answeredAt).length;

type Params = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const anonymous = anonymousWriteError(actor);
  if (anonymous) return NextResponse.json({ error: anonymous }, { status: 400 });

  const { id } = await params;
  const body = await req.json().catch(() => null);
  if (!body || typeof body.text !== "string") {
    return NextResponse.json({ error: "text is required" }, { status: 400 });
  }

  try {
    // 画面の定型ボタン(週次の「このまま」・催促・締切変更)は kind=note で記録する。
    // 会話のコメントと区別し、AIへの返信待ち(needsResponse)や停滞の判定に混ぜない
    // 判断待ちのタスクへの人間のコメントは、未回答の質問への回答にする(AIに届かず止まるのを防ぐ)
    if (body.kind !== "note") {
      const answered = answerViaCommentWithTask(id, body.text, actor);
      if (answered) {
        return NextResponse.json(
          { ok: true, answeredQuestion: answered.question.id, questionText: answered.question.text, remainingQuestions: listOpenCount(id), task: answered.task, withdrawnOthers: answered.withdrawnOthers },
          { status: 201 }
        );
      }
      // 片付けを望んだらしい回答の後の「Archive する」は、その場で片付ける
      const archived = archiveByFollowUp(id, body.text, actor);
      if (archived) return NextResponse.json({ ok: true, task: archived, archivedByComment: true }, { status: 201 });
    }
    const ok = body.kind === "note" ? addNote(id, body.text, actor) : addComment(id, body.text, actor);
    if (!ok) {
      return NextResponse.json({ error: "not found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true }, { status: 201 });
  } catch (err) {
    if (err instanceof ValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    throw err;
  }
}

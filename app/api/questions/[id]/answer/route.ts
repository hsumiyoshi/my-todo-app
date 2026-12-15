import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { answerQuestion, questionTaskId } from "@/lib/questions";
import { ValidationError } from "@/lib/tasks";
import { addAttachments, attachmentNote, nextPosition, removeAttachments } from "@/lib/attachments";
import { readPhotoForm } from "@/lib/photoForm";

type Params = { params: Promise<{ id: string }> };

/**
 * 回答: { answer, fromDraft? } — 回答後、未回答が残っていなければタスクは自動でTodoへ。
 * 「ほかの答えを書く」で写真を添えると multipart で届く(#440)。answer と images・sizes。
 * fromDraft は、クローンの下書き(#1261)の「この答えで送る」「直して送る」から送った時の、下書きの番号(直したかを数える)。
 * 下書きと違う答えにした時は、返事に differedDraft(下書きの番号)が付く(#1439。一言の訳は app/api/clone/drafts/[id]/reason)
 */
export async function POST(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await params;
  const photoForm = await readPhotoForm(req).catch(() => undefined);
  if (photoForm === undefined) return NextResponse.json({ error: "写真を multipart/form-data で送ってください" }, { status: 400 });
  const body = photoForm ? { answer: String(photoForm.form.get("answer") ?? "") } : await req.json().catch(() => null);
  const images = photoForm?.images ?? [];
  // 写真だけの答えも受ける(文は写真の知らせだけになる)
  if (!body?.answer && images.length === 0) {
    return NextResponse.json({ error: "answer is required" }, { status: 400 });
  }
  if (images.length > 0 && actor !== "human") return NextResponse.json({ error: "写真は人間が添えます" }, { status: 403 });
  // 足した写真の番号。回答が断られたら、写真も消す(写真だけが残ると、AIが読む手がかりが無い)
  let added: string[] = [];
  try {
    if (images.length > 0) {
      const taskId = questionTaskId(Number(id));
      if (!taskId) return NextResponse.json({ error: "not found" }, { status: 404 });
      const from = nextPosition(taskId);
      added = addAttachments(taskId, images, actor).map((m) => m.id);
      // AIへは、答えの文の末尾で知らせる(文が空なら、写真の知らせだけを答えにする)
      body.answer = [String(body.answer ?? "").trim(), attachmentNote(images.length, from)].filter(Boolean).join("\n\n");
    }
    // 型は台帳で確かめる(String() で包むと、オブジェクトが "[object Object]" として回答になっていた)
    const fromDraft = !photoForm && Number.isInteger(body.fromDraft) ? (body.fromDraft as number) : null;
    const result = answerQuestion(Number(id), body.answer, actor, { fromDraft });
    return NextResponse.json({ ...result, ...(added.length ? { photos: added.length } : {}) });
  } catch (err) {
    removeAttachments(added);
    if (err instanceof ValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    throw err;
  }
}

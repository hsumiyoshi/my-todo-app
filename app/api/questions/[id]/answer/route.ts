import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { answerQuestion, questionTaskId } from "@/lib/questions";
import { ValidationError } from "@/lib/tasks";
import { attachAll, notByHuman, sentCount, unreadable, withNote, type Attached } from "@/lib/attachAll";
import { readPhotoForm } from "@/lib/photoForm";
import { once } from "@/lib/sentOnce";

type Params = { params: Promise<{ id: string }> };

/**
 * 回答: { answer, fromDraft? } — 回答後、未回答が残っていなければタスクは自動でTodoへ。
 * 写真やファイルを添えると multipart で届く(#440・#1794・#1811)。answer・fromDraft と、lib/photoForm.ts の欄。
 * fromDraft は、クローンの下書き(#1261)の「この答えで送る」「直して送る」から送った時の、下書きの番号(直したかを数える)。
 * 下書きと違う答えにした時は、返事に differedDraft(下書きの番号)が付く(#1439。一言の訳は app/api/clone/drafts/[id]/reason)
 */
export async function POST(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await params;
  const photoForm = await readPhotoForm(req).catch(unreadable);
  if (photoForm instanceof NextResponse) return photoForm;
  const body = photoForm
    ? { answer: String(photoForm.form.get("answer") ?? ""), fromDraft: Number(photoForm.form.get("fromDraft") ?? NaN) }
    : await req.json().catch(() => null);
  const attached = sentCount(photoForm) > 0;
  // 写真やファイルだけの答えも受ける(文は知らせだけになる)
  if (!body?.answer && !attached) {
    return NextResponse.json({ error: "answer is required" }, { status: 400 });
  }
  const refused = notByHuman(photoForm, actor);
  if (refused) return refused;
  // 返事が切れて、同じ送りがもう一度来た時は、前の返事を返す(#1794)
  return once(photoForm?.form.get("sendId"), async () => {
    // 回答が断られたら、添えた物も戻す
    let added: Attached | null = null;
    // 選んだ物が秘書の案と同じかは、添えた物の知らせを付ける前の文で比べる(#1811。付けた後だと、同じ答えでも訳を聞いていた)
    const words = attached ? String(body.answer ?? "") : undefined;
    try {
      if (attached) {
        const taskId = questionTaskId(Number(id));
        if (!taskId) return NextResponse.json({ error: "not found" }, { status: 404 });
        added = attachAll(taskId, photoForm, actor);
        // AIへは、答えの文の末尾で知らせる(文が空なら、知らせだけを答えにする)
        body.answer = withNote(String(body.answer ?? ""), added.note);
      }
      // 型は台帳で確かめる(String() で包むと、オブジェクトが "[object Object]" として回答になっていた)
      const fromDraft = Number.isInteger(body.fromDraft) ? (body.fromDraft as number) : null;
      const result = answerQuestion(Number(id), body.answer, actor, { fromDraft, words });
      return NextResponse.json({ ...result, ...added?.counts });
    } catch (err) {
      added?.undo();
      if (err instanceof ValidationError) {
        return NextResponse.json({ error: err.message }, { status: 400 });
      }
      throw err;
    }
  });
}

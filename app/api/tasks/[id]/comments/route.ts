import { NextRequest, NextResponse } from "next/server";
import { anonymousWriteError, authenticateApi } from "@/lib/auth";
import { addComment, addMemo, addNote, archiveByFollowUp, getTask, nextRound, reviewTask, ValidationError } from "@/lib/tasks";
import { isReportPending } from "@/lib/transitions";
import { attachAll, notByHuman, sentCount, unreadable, withNote, type Attached } from "@/lib/attachAll";
import { readPhotoForm } from "@/lib/photoForm";
import { writeHumanComment } from "@/lib/reach";
import { once } from "@/lib/sentOnce";
import { answerViaCommentWithTask, questionsForTask } from "@/lib/questions";

const listOpenCount = (id: string) => questionsForTask(id).filter((q) => !q.answeredAt).length;

type Params = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const anonymous = anonymousWriteError(actor);
  if (anonymous) return NextResponse.json({ error: anonymous }, { status: 400 });

  const { id } = await params;
  // 返信に写真やファイルを添えた時は multipart で届く(#427・#1794)。text と、lib/photoForm.ts の欄
  const photoForm = await readPhotoForm(req).catch(unreadable);
  if (photoForm instanceof NextResponse) return photoForm;
  const body = photoForm
    ? { text: String(photoForm.form.get("text") ?? ""), continue: photoForm.form.get("continue") === "1", to: photoForm.form.get("to") ?? undefined, memo: photoForm.form.get("memo") === "1" }
    : await req.json().catch(() => null);
  if (!body || typeof body.text !== "string") {
    return NextResponse.json({ error: "text is required" }, { status: 400 });
  }
  const refused = notByHuman(photoForm, actor);
  if (refused) return refused;
  // 自分用の覚え書き(#1792)。AI は呼ばない。質問への答え・報告への返事にもしない
  const memo = body.memo === true;
  if (memo && actor !== "human") return NextResponse.json({ error: "自分用の覚え書きは、人間だけが書けます" }, { status: 403 });
  // 返事が切れて、同じ送りがもう一度来た時は、前の返事を返す(#1794)
  return once(photoForm?.form.get("sendId"), async () => {
    // コメントが断られたら、添えた物も戻す
    let added: Attached | null = null;
    const undo = () => added?.undo();

    try {
      if (sentCount(photoForm) > 0) {
        const at = getTask(id);
        if (!at) return NextResponse.json({ error: "not found" }, { status: 404 });
        // 完了した繰り返しに送る写真は、文と同じ次の回に付ける(#1792)
        const home = (!memo && body.to && at.status === "done" && nextRound(id)?.id) || id;
        added = attachAll(home, photoForm, actor);
        // AIへは、返信の末尾で知らせる(本文が空なら、知らせだけを返信にする)
        body.text = withNote(body.text, added.note);
      }
      if (memo) {
        if (!addMemo(id, body.text)) {
          undo();
          return NextResponse.json({ error: "not found" }, { status: 404 });
        }
        return NextResponse.json({ ok: true, memo: true, ...added?.counts }, { status: 201 });
      }
      // タスクの詳細で、報告待ちのタスクに人間が書いたコメントは、「続けて依頼する」と同じにする(#1058)。
      // 人間は「タスクを開いてコメントを打った時も、続けて依頼すると同じ動きにしてほしい」と頼んだ。
      // 前は返事だけを求め(#714)、AI は返事をするだけで続きをしなかった。AI の画面は、報告に返信の欄を出さない(前から「続けて依頼する」で届ける)。
      // 書いている間に別の所で選ばれていたら、ふつうのコメントとして残す(書いた文を消さない)
      if (body.continue === true && actor === "human" && body.kind !== "note") {
        const current = getTask(id);
        if (current && isReportPending(current)) {
          const task = reviewTask(id, "reject", body.text, actor);
          return NextResponse.json({ ok: true, continued: true, task, ...added?.counts }, { status: 201 });
        }
      }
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
      // 人間の担当のタスクのコメントは、画面で選んだ AI に届ける(#1777)。to が無ければ、アプリの決めた初めの値にする
      const mine = actor === "human" && body.kind !== "note" ? getTask(id) : null;
      const to = body.to === null || typeof body.to === "string" ? (body.to as string | null) : undefined;
      const sent = mine ? writeHumanComment(mine, body.text, to) : undefined;
      const ok = mine ? !!sent : body.kind === "note" ? addNote(id, body.text, actor) : addComment(id, body.text, actor);
      if (!ok) {
        undo();
        return NextResponse.json({ error: "not found" }, { status: 404 });
      }
      return NextResponse.json({ ok: true, ...added?.counts, ...(sent?.sentTo ? { sentTo: sent.sentTo } : {}), ...(sent?.next ? { next: sent.next } : {}) }, { status: 201 });
    } catch (err) {
      undo();
      if (err instanceof ValidationError) {
        return NextResponse.json({ error: err.message }, { status: 400 });
      }
      throw err;
    }
  });
}

import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { getTask, rejectTarget, reviewTaskWithDraft, ValidationError } from "@/lib/tasks";
import { attachAll, notByHuman, sentCount, unreadable, withNote, type Attached } from "@/lib/attachAll";
import { readPhotoForm } from "@/lib/photoForm";
import { once } from "@/lib/sentOnce";
import { replyFromPicks } from "@/lib/reportReply";

type Params = { params: Promise<{ id: string }> };

/**
 * AIの報告への判断: { action: "approve" | "reject" | "withdraw" | "takeover" | "undo", reason?: string }。
 * approve=完了にする / reject=続けて依頼する / withdraw=取り下げる / takeover=自分で続ける(#279) /
 * undo=直前の完了にする・取り下げる・自分で続けるの取り消し。
 * 続けて依頼する時に写真やファイルを添えると multipart で届く(#430・#1794)。action・reason と、lib/photoForm.ts の欄。
 * picks は、報告の「決める事」で押した物(#1625。reject の時だけ)。[{ opt: 0 } | { back: 0 } | { later: true }] を決める事の順に並べ、
 * 見ていた報告の時刻 reportedAt と、添える文 note(任意)も送る。返事の文はサーバーが作る。
 * fromDraft は、クローンの下書き(#1261)の「この答えで送る」「直して送る」から選んだ時の、下書きの番号(直したかを数える)。
 * 下書きと違う選び方にした時は、返事に differedDraft(下書きの番号)を添える(#1439。一言の訳は app/api/clone/drafts/[id]/reason)
 */
export async function POST(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await params;
  const photoForm = await readPhotoForm(req).catch(unreadable);
  if (photoForm instanceof NextResponse) return photoForm;
  const body = photoForm
    ? { action: String(photoForm.form.get("action") ?? ""), reason: String(photoForm.form.get("reason") ?? "") }
    : await req.json().catch(() => null);
  if (!body || !["approve", "reject", "withdraw", "takeover", "undo"].includes(body.action)) {
    return NextResponse.json({ error: "action must be approve, reject, withdraw, takeover or undo" }, { status: 400 });
  }
  const attached = sentCount(photoForm) > 0;
  const picked = !photoForm && (body as { picks?: unknown }).picks !== undefined;
  if (picked && body.action !== "reject") return NextResponse.json({ error: "picks を送れるのは「続けて依頼する」だけです" }, { status: 400 });
  if (picked && actor !== "human") return NextResponse.json({ error: "報告を選べるのは人間だけです" }, { status: 403 });
  const refused = notByHuman(photoForm, actor);
  if (refused) return refused;
  if (attached && body.action !== "reject") return NextResponse.json({ error: "写真とファイルを添えられるのは「続けて依頼する」だけです" }, { status: 400 });
  // 返事が切れて、同じ送りがもう一度来た時は、前の返事を返す(#1794)
  return once(photoForm?.form.get("sendId"), async () => {
    // 判断が断られたら、添えた物も戻す
    let added: Attached | null = null;
    try {
      if (attached) {
        if (!getTask(id)) return NextResponse.json({ error: "not found" }, { status: 404 });
        // 日課は次の回でやり直すので、添えた物もそちらへ付ける
        added = attachAll(rejectTarget(id), photoForm, actor);
        // AIへは、続けて頼む文の末尾で知らせる(文が空なら、知らせだけを頼む文にする)
        body.reason = withNote(String(body.reason ?? ""), added.note);
      }
      const fromDraft = !photoForm && Number.isInteger((body as { fromDraft?: unknown }).fromDraft) ? ((body as { fromDraft: number }).fromDraft) : null;
      if (picked && !getTask(id)) return NextResponse.json({ error: "not found" }, { status: 404 });
      const reply = picked ? replyFromPicks(id, body as { picks?: unknown; note?: unknown; reportedAt?: unknown }) : null;
      const { task, differedDraft } = reviewTaskWithDraft(id, body.action, reply?.text ?? body.reason, actor, { fromDraft, picks: reply?.picks });
      if (!task) {
        added?.undo();
        return NextResponse.json({ error: "not found" }, { status: 404 });
      }
      // differedDraft は、秘書の下書きと違う選び方にした時の下書きの番号。画面が一言の訳の欄を出す(#1439)
      return NextResponse.json({ task, ...added?.counts, ...(differedDraft ? { differedDraft } : {}) });
    } catch (err) {
      added?.undo();
      if (err instanceof ValidationError) {
        return NextResponse.json({ error: err.message }, { status: 400 });
      }
      throw err;
    }
  });
}

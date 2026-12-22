import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { getTask, rejectTarget, reviewTaskWithDraft, ValidationError } from "@/lib/tasks";
import { addAttachments, attachmentNote, nextPosition, removeAttachments } from "@/lib/attachments";
import { readPhotoForm } from "@/lib/photoForm";
import { replyFromPicks } from "@/lib/reportReply";

type Params = { params: Promise<{ id: string }> };

/**
 * AIの報告への判断: { action: "approve" | "reject" | "withdraw" | "takeover" | "undo", reason?: string }。
 * approve=完了にする / reject=続けて依頼する / withdraw=取り下げる / takeover=自分で続ける(#279) /
 * undo=直前の完了にする・取り下げる・自分で続けるの取り消し。
 * 続けて依頼する時に写真を添えると multipart で届く(#430)。action・reason と images・sizes。
 * picks は、報告の「決める事」で押した物(#1625。reject の時だけ)。[{ opt: 0 } | { back: 0 } | { later: true }] を決める事の順に並べ、
 * 見ていた報告の時刻 reportedAt と、添える文 note(任意)も送る。返事の文はサーバーが作る。
 * fromDraft は、クローンの下書き(#1261)の「この答えで送る」「直して送る」から選んだ時の、下書きの番号(直したかを数える)。
 * 下書きと違う選び方にした時は、返事に differedDraft(下書きの番号)を添える(#1439。一言の訳は app/api/clone/drafts/[id]/reason)
 */
export async function POST(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await params;
  const photoForm = await readPhotoForm(req).catch(() => undefined);
  if (photoForm === undefined) return NextResponse.json({ error: "写真を multipart/form-data で送ってください" }, { status: 400 });
  const body = photoForm
    ? { action: String(photoForm.form.get("action") ?? ""), reason: String(photoForm.form.get("reason") ?? "") }
    : await req.json().catch(() => null);
  if (!body || !["approve", "reject", "withdraw", "takeover", "undo"].includes(body.action)) {
    return NextResponse.json({ error: "action must be approve, reject, withdraw, takeover or undo" }, { status: 400 });
  }
  const images = photoForm?.images ?? [];
  const picked = !photoForm && (body as { picks?: unknown }).picks !== undefined;
  if (picked && body.action !== "reject") return NextResponse.json({ error: "picks を送れるのは「続けて依頼する」だけです" }, { status: 400 });
  if (picked && actor !== "human") return NextResponse.json({ error: "報告を選べるのは人間だけです" }, { status: 403 });
  if (images.length > 0 && actor !== "human") return NextResponse.json({ error: "写真は人間が添えます" }, { status: 403 });
  if (images.length > 0 && body.action !== "reject") return NextResponse.json({ error: "写真を添えられるのは「続けて依頼する」だけです" }, { status: 400 });
  // 足した写真の番号。判断が断られたら、写真も消す(写真だけが残ると、AIが読む手がかりが無い)
  let added: string[] = [];
  try {
    if (images.length > 0) {
      if (!getTask(id)) return NextResponse.json({ error: "not found" }, { status: 404 });
      // 日課は次の回でやり直すので、写真もそちらへ付ける
      const target = rejectTarget(id);
      const from = nextPosition(target);
      added = addAttachments(target, images, actor).map((m) => m.id);
      // AIへは、続けて頼む文の末尾で知らせる(文が空なら、写真の知らせだけを頼む文にする)
      body.reason = [String(body.reason ?? "").trim(), attachmentNote(images.length, from)].filter(Boolean).join("\n\n");
    }
    const fromDraft = !photoForm && Number.isInteger((body as { fromDraft?: unknown }).fromDraft) ? ((body as { fromDraft: number }).fromDraft) : null;
    if (picked && !getTask(id)) return NextResponse.json({ error: "not found" }, { status: 404 });
    const reply = picked ? replyFromPicks(id, body as { picks?: unknown; note?: unknown; reportedAt?: unknown }) : null;
    const { task, differedDraft } = reviewTaskWithDraft(id, body.action, reply?.text ?? body.reason, actor, { fromDraft, picks: reply?.picks });
    if (!task) {
      removeAttachments(added);
      return NextResponse.json({ error: "not found" }, { status: 404 });
    }
    // differedDraft は、秘書の下書きと違う選び方にした時の下書きの番号。画面が一言の訳の欄を出す(#1439)
    return NextResponse.json({ task, ...(added.length ? { photos: added.length } : {}), ...(differedDraft ? { differedDraft } : {}) });
  } catch (err) {
    removeAttachments(added);
    if (err instanceof ValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    throw err;
  }
}

import { NextRequest, NextResponse } from "next/server";
import { anonymousWriteError, authenticateApi } from "@/lib/auth";
import { unreadable } from "@/lib/attachAll";
import { captureReaders, createCapture } from "@/lib/attachments";
import { readPhotoForm } from "@/lib/photoForm";
import { ValidationError } from "@/lib/tasks";

/** 写真の取り込み画面の準備: 読むAIの候補 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({ readers: captureReaders() });
}

/**
 * 写真を送って、取り込みのタスクを作る(#239)。multipart/form-data:
 * images(写真。複数)・sizes(各写真の "幅x高さ"。画面が縮めた後の大きさ)・photoUploads(多い時に、先に送り終えた写真)・
 * note(AIへの一言)・reader(読むAI)・
 * clientId(端末が付けた識別子。押し直しを1件にまとめる)
 */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const anonymous = anonymousWriteError(actor);
  if (anonymous) return NextResponse.json({ error: anonymous }, { status: 400 });
  // 写真を送るのは人間だけ。AIが作ると、人間が撮っていない物が取り込みとして並ぶ
  if (actor !== "human") return NextResponse.json({ error: "写真の取り込みは人間が送ります" }, { status: 403 });
  const sent = await readPhotoForm(req).catch(unreadable);
  if (sent instanceof NextResponse) return sent;
  if (!sent) return NextResponse.json({ error: "写真を multipart/form-data で送ってください" }, { status: 400 });
  const { form, images, photoUploads } = sent;
  try {
    const result = createCapture(
      {
        images,
        photoUploads,
        note: String(form.get("note") ?? ""),
        reader: String(form.get("reader") ?? "") || undefined,
        clientId: String(form.get("clientId") ?? "") || undefined,
      },
      actor
    );
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    if (err instanceof ValidationError) return NextResponse.json({ error: err.message }, { status: 400 });
    throw err;
  }
}

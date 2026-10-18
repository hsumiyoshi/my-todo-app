import { NextRequest, NextResponse } from "next/server";
import { anonymousWriteError, authenticateApi } from "@/lib/auth";
import { captureReaders, createCapture, MAX_CAPTURE_IMAGES } from "@/lib/attachments";
import { ValidationError } from "@/lib/tasks";

/** 写真の取り込み画面の準備: 読むAIの候補と、1回に送れる枚数 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({ readers: captureReaders(), maxImages: MAX_CAPTURE_IMAGES });
}

/**
 * 写真を送って、取り込みのタスクを作る(#239)。multipart/form-data:
 * images(写真。複数)・sizes(各写真の "幅x高さ"。画面が縮めた後の大きさ)・note(AIへの一言)・reader(読むAI)・
 * clientId(端末が付けた識別子。押し直しを1件にまとめる)
 */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const anonymous = anonymousWriteError(actor);
  if (anonymous) return NextResponse.json({ error: anonymous }, { status: 400 });
  // 写真を送るのは人間だけ。AIが作ると、人間が撮っていない物が取り込みとして並ぶ
  if (actor !== "human") return NextResponse.json({ error: "写真の取り込みは人間が送ります" }, { status: 403 });
  const form = await req.formData().catch(() => null);
  if (!form) return NextResponse.json({ error: "写真を multipart/form-data で送ってください" }, { status: 400 });
  const files = form.getAll("images").filter((f): f is File => typeof f === "object" && f !== null && "arrayBuffer" in f);
  const sizes = form.getAll("sizes").map((s) => String(s).split("x").map(Number));
  try {
    const images = await Promise.all(
      files.map(async (f, i) => ({ data: Buffer.from(await f.arrayBuffer()), width: sizes[i]?.[0], height: sizes[i]?.[1] }))
    );
    const result = createCapture(
      {
        images,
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

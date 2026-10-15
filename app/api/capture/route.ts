import { NextRequest, NextResponse } from "next/server";
import { anonymousWriteError, authenticateApi } from "@/lib/auth";
import { captureReaders, createCapture, MAX_CAPTURE_IMAGES, MAX_CAPTURE_TEXT } from "@/lib/attachments";
import { ValidationError } from "@/lib/tasks";

/** 取り込み画面の準備: 読むAIの候補と、1回に送れる枚数・話した内容の文字数 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({ readers: captureReaders(), maxImages: MAX_CAPTURE_IMAGES, maxText: MAX_CAPTURE_TEXT });
}

/**
 * 写真や話した内容を送って、取り込みのタスクを作る(#239・#246)。multipart/form-data:
 * images(写真。複数)・sizes(各写真の "幅x高さ"。画面が縮めた後の大きさ)・text(話した内容)・note(AIへの一言)・reader(読むAI)
 */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const anonymous = anonymousWriteError(actor);
  if (anonymous) return NextResponse.json({ error: anonymous }, { status: 400 });
  // 写真を送るのは人間だけ。取り込みは完了が自動承認になるので、AIが作ると検収を飛ばせる
  if (actor !== "human") return NextResponse.json({ error: "取り込みは人間が送ります" }, { status: 403 });
  const form = await req.formData().catch(() => null);
  if (!form) return NextResponse.json({ error: "写真や話した内容を multipart/form-data で送ってください" }, { status: 400 });
  const files = form.getAll("images").filter((f): f is File => typeof f === "object" && f !== null && "arrayBuffer" in f);
  const sizes = form.getAll("sizes").map((s) => String(s).split("x").map(Number));
  try {
    const images = await Promise.all(
      files.map(async (f, i) => ({ data: Buffer.from(await f.arrayBuffer()), width: sizes[i]?.[0], height: sizes[i]?.[1] }))
    );
    const result = createCapture(
      { images, text: String(form.get("text") ?? ""), note: String(form.get("note") ?? ""), reader: String(form.get("reader") ?? "") || undefined },
      actor
    );
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    if (err instanceof ValidationError) return NextResponse.json({ error: err.message }, { status: 400 });
    throw err;
  }
}

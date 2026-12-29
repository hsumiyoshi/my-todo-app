import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { UPLOAD_PIECE } from "@/lib/fileRules";
import { continueUpload } from "@/lib/files";
import { dropUpload, touchUploads, uploadSize } from "@/lib/fileStore";
import { ValidationError } from "@/lib/tasks";

type Params = { params: Promise<{ id: string }> };

/** どこまで届いているか(#1818)。前の送りで使われたか、消えていれば 404。画面は、もう一度「送る」を押した時に確かめる */
export async function GET(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "ファイルは、人間が添えます" }, { status: 403 });
  const { id } = await params;
  touchUploads([id]);
  const size = uploadSize(id);
  return size === null ? NextResponse.json({ error: "not found" }, { status: 404 }) : NextResponse.json({ size }, { headers: { "Cache-Control": "no-store" } });
}

/**
 * 大きいファイルの続きを、1切れ書き足す(#1794)。?at= は、何バイト目からか。&name= は、頭の1切れに付ける(中身の種類を、先に確かめる)。
 * 今の終わりと合わない時は 409 で、今の大きさを返す。画面は、そこから送り直す(電波が切れた後)
 */
export async function PUT(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "ファイルは、人間が添えます" }, { status: 403 });
  const raw = req.nextUrl.searchParams.get("at") ?? "";
  const at = Number(raw);
  if (!/^\d{1,12}$/.test(raw)) return NextResponse.json({ error: "at が要ります" }, { status: 400 });
  // メモリに載せる前に断る
  if (Number(req.headers.get("content-length") ?? 0) > UPLOAD_PIECE) return NextResponse.json({ error: "1回に送る物が大きすぎます" }, { status: 413 });
  const data = Buffer.from(await req.arrayBuffer());
  if (!data.length || data.length > UPLOAD_PIECE) return NextResponse.json({ error: "1回に送る物の大きさが合いません" }, { status: data.length ? 413 : 400 });
  try {
    const r = continueUpload((await params).id, at, data, req.nextUrl.searchParams.get("name") ?? undefined);
    if (!r) return NextResponse.json({ error: "not found" }, { status: 404 });
    return NextResponse.json({ size: r.size }, { status: r.ok ? 200 : 409 });
  } catch (err) {
    if (err instanceof ValidationError) return NextResponse.json({ error: err.message }, { status: 400 });
    throw err;
  }
}

/** 送る前に外した物の、送りかけを消す(#1818)。残すと、1日の間、空きを使う。もう無い時も、消えた事にする */
export async function DELETE(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "ファイルは、人間が添えます" }, { status: 403 });
  dropUpload((await params).id);
  return new NextResponse(null, { status: 204 });
}

import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { UPLOAD_PIECE } from "@/lib/fileRules";
import { continueUpload } from "@/lib/files";
import { ValidationError } from "@/lib/tasks";

type Params = { params: Promise<{ id: string }> };

/**
 * 大きいファイルの続きを、1切れ書き足す(#1794)。?at= は、何バイト目からか。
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
    const r = continueUpload((await params).id, at, data);
    if (!r) return NextResponse.json({ error: "not found" }, { status: 404 });
    return NextResponse.json({ size: r.size }, { status: r.ok ? 200 : 409 });
  } catch (err) {
    if (err instanceof ValidationError) return NextResponse.json({ error: err.message }, { status: 400 });
    throw err;
  }
}

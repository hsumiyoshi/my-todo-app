import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { UPLOAD_PIECE } from "@/lib/fileRules";
import { startUpload } from "@/lib/files";
import { ValidationError } from "@/lib/tasks";

/**
 * 大きいファイル(zip・動画・音声・Office。#1794)を送り始める。名前と大きさを見て、受け取れる時は番号を返す。
 * 中身は PUT /api/files/uploads/:id で少しずつ送り、送り終えたら、コメントの uploads に番号を書く
 */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "ファイルは、人間が添えます" }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { name?: unknown; bytes?: unknown } | null;
  if (typeof body?.name !== "string" || typeof body.bytes !== "number") return NextResponse.json({ error: "name と bytes が要ります" }, { status: 400 });
  try {
    return NextResponse.json({ id: startUpload({ name: body.name, bytes: body.bytes }), piece: UPLOAD_PIECE }, { status: 201 });
  } catch (err) {
    if (err instanceof ValidationError) return NextResponse.json({ error: err.message }, { status: 400 });
    throw err;
  }
}

import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { UPLOAD_PIECE } from "@/lib/fileRules";
import { startUpload } from "@/lib/files";
import { heldBytes, roomBytes, touchUploads } from "@/lib/fileStore";
import { ValidationError } from "@/lib/tasks";

/**
 * あと何バイト置けるか(#1818)。画面は、選んだ時に比べ、入らない物を送る前に知らせる。
 * ?mine= は、画面がもう送った物の番号(コンマで並べる)。held は、ほかの送りかけが使っている大きさ
 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "ファイルは、人間が添えます" }, { status: 403 });
  const mine = (req.nextUrl.searchParams.get("mine") ?? "").split(",").filter(Boolean);
  touchUploads(mine);
  return NextResponse.json({ room: roomBytes(), held: heldBytes(mine) }, { headers: { "Cache-Control": "no-store" } });
}

/**
 * 大きいファイル(zip・動画・音声・Office と、大きい PDF・文字・多い時の写真。#1794・#1818)を送り始める。名前と大きさを見て、受け取れる時は番号を返す。
 * rest と mine は、一緒に送る物の残りの大きさと、もう送った物の番号(startUpload を参照)。
 * 中身は PUT /api/files/uploads/:id で少しずつ送り、送り終えたら、コメントの uploads に番号を書く
 */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "ファイルは、人間が添えます" }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { name?: unknown; bytes?: unknown; rest?: unknown; mine?: unknown } | null;
  if (typeof body?.name !== "string" || typeof body.bytes !== "number") return NextResponse.json({ error: "name と bytes が要ります" }, { status: 400 });
  const rest = typeof body.rest === "number" ? body.rest : undefined;
  const mine = Array.isArray(body.mine) ? body.mine.filter((x): x is string => typeof x === "string") : undefined;
  try {
    return NextResponse.json({ id: startUpload({ name: body.name, bytes: body.bytes, rest, mine }), piece: UPLOAD_PIECE }, { status: 201 });
  } catch (err) {
    if (err instanceof ValidationError) return NextResponse.json({ error: err.message }, { status: 400 });
    throw err;
  }
}

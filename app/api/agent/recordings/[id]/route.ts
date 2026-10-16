import { NextRequest, NextResponse } from "next/server";
import { isApiTokenValid } from "@/lib/auth";
import { getRecording } from "@/lib/days";

/**
 * セッション用: 録音を取り出す(RENSHU_API_TOKEN)。セッションはファイルに落として文字にする:
 *   curl -sf -H "Authorization: Bearer $RENSHU_API_TOKEN" -o rec.m4a <この道>
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isApiTokenValid(req.headers.get("authorization"))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await params;
  const rec = /^\d+$/.test(id) ? getRecording(Number(id)) : null;
  if (!rec) return NextResponse.json({ error: "not found" }, { status: 404 });
  return new NextResponse(new Uint8Array(rec.data), {
    headers: { "Content-Type": rec.mime, "Content-Length": String(rec.bytes), "Cache-Control": "no-store", "X-Recording-Kind": rec.kind, "X-Recording-Date": rec.date },
  });
}

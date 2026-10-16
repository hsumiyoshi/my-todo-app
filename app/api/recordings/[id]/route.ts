import { NextRequest, NextResponse } from "next/server";
import { getRecording } from "@/lib/days";

/** 自分の録音を聞き返す(ログインした本人だけ。middleware が確かめる) */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const rec = /^\d+$/.test(id) ? getRecording(Number(id)) : null;
  if (!rec) return NextResponse.json({ error: "not found" }, { status: 404 });
  return new NextResponse(new Uint8Array(rec.data), {
    headers: { "Content-Type": rec.mime, "Content-Length": String(rec.bytes), "Cache-Control": "private, no-store" },
  });
}

import { NextRequest, NextResponse } from "next/server";
import { humanOnly, idOf } from "@/lib/voice/http";
import { deleteOmiSummary } from "@/lib/voice/store";

export const dynamic = "force-dynamic";

/** Omi の要約だけが届いた会話(#813)を消す。人間の画面だけ。全文のある会話は、会話を消すと要約も消える */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const id = idOf((await params).id);
  if (id === null || !deleteOmiSummary(id)) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ ok: true });
}

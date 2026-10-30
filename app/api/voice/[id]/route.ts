import { NextRequest, NextResponse } from "next/server";
import { humanOnly, idOf } from "@/lib/voice/http";
import { deleteConversation, getConversation } from "@/lib/voice/store";

export const dynamic = "force-dynamic";

/** 会話1件の全文(#398)。人間の画面だけ */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const id = idOf((await params).id);
  const c = id === null ? null : getConversation(id);
  if (!c) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ conversation: c });
}

/** 会話を全文ごと消す。人間の画面だけ */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const id = idOf((await params).id);
  if (id === null || !deleteConversation(id)) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ ok: true });
}

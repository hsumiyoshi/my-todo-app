import { NextRequest, NextResponse } from "next/server";
import { humanOnly, idOf } from "@/lib/voice/http";
import { deleteConversation, getConversation, setKeep } from "@/lib/voice/store";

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

/** 「残す」の印を付ける・外す(#398 の F)。残す会話は毎日のバックアップに入る。人間の画面だけ */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const id = idOf((await params).id);
  const body = (await req.json().catch(() => null)) as { keep?: unknown } | null;
  if (typeof body?.keep !== "boolean") return NextResponse.json({ error: "keep は true か false で送ってください" }, { status: 400 });
  const c = id === null ? null : setKeep(id, body.keep);
  if (!c) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ conversation: c });
}

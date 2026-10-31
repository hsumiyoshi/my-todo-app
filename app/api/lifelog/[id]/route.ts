import { NextRequest, NextResponse } from "next/server";
import { humanOnly, idOf } from "@/lib/lifelog/http";
import { deleteEvent } from "@/lib/lifelog/store";

export const dynamic = "force-dynamic";

/** 記録を1件消す(#406)。人間の画面だけ */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const id = idOf((await params).id);
  if (id === null || !deleteEvent(id)) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ ok: true });
}

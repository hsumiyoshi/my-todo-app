import { NextRequest, NextResponse } from "next/server";
import { anonymousWriteError, authenticateApi } from "@/lib/auth";
import { deleteDayNote } from "@/lib/days";

type Params = { params: Promise<{ id: string }> };

/** 注記を消す */
export async function DELETE(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const anonymous = anonymousWriteError(actor);
  if (anonymous) return NextResponse.json({ error: anonymous }, { status: 400 });
  const { id } = await params;
  const n = Number(id);
  if (!Number.isInteger(n) || !deleteDayNote(n, actor)) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ ok: true });
}

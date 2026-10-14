import { NextRequest, NextResponse } from "next/server";
import { anonymousWriteError, authenticateApi } from "@/lib/auth";
import { updateReferenceItem } from "@/lib/reference";
import { ValidationError } from "@/lib/tasks";

type Params = { params: Promise<{ id: string }> };

/** 画面から型を1件直す。{ pattern?, note?, source?, url? } のうち渡した欄だけ変える */
export async function PATCH(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const anonymous = anonymousWriteError(actor);
  if (anonymous) return NextResponse.json({ error: anonymous }, { status: 400 });
  const id = Number((await params).id);
  if (!Number.isInteger(id)) return NextResponse.json({ error: "id が違います" }, { status: 400 });
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return NextResponse.json({ error: "直す中身を渡してください" }, { status: 400 });
  try {
    updateReferenceItem(id, body, actor);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof ValidationError) return NextResponse.json({ error: err.message }, { status: 400 });
    throw err;
  }
}

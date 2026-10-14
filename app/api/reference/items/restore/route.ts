import { NextRequest, NextResponse } from "next/server";
import { anonymousWriteError, authenticateApi } from "@/lib/auth";
import { restoreReferenceItems } from "@/lib/reference";
import { ValidationError } from "@/lib/tasks";

/** 消した型を戻す(取り消し)。{ rows: delete が返した中身 } */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const anonymous = anonymousWriteError(actor);
  if (anonymous) return NextResponse.json({ error: anonymous }, { status: 400 });
  const body = await req.json().catch(() => null);
  try {
    return NextResponse.json({ restored: restoreReferenceItems(body?.rows, actor) });
  } catch (err) {
    if (err instanceof ValidationError) return NextResponse.json({ error: err.message }, { status: 400 });
    throw err;
  }
}

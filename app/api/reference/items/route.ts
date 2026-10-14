import { NextRequest, NextResponse } from "next/server";
import { anonymousWriteError, authenticateApi } from "@/lib/auth";
import { addReferenceItem } from "@/lib/reference";
import { ValidationError } from "@/lib/tasks";

/** 画面から型を1件足す。{ scene, pattern, note, source?, url? } */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const anonymous = anonymousWriteError(actor);
  if (anonymous) return NextResponse.json({ error: anonymous }, { status: 400 });
  const body = await req.json().catch(() => null);
  if (typeof body?.scene !== "number") return NextResponse.json({ error: "scene(数)を渡してください" }, { status: 400 });
  try {
    return NextResponse.json({ item: addReferenceItem(body.scene, body, actor) }, { status: 201 });
  } catch (err) {
    if (err instanceof ValidationError) return NextResponse.json({ error: err.message }, { status: 400 });
    throw err;
  }
}

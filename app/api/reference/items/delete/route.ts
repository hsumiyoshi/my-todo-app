import { NextRequest, NextResponse } from "next/server";
import { anonymousWriteError, authenticateApi } from "@/lib/auth";
import { deleteReferenceItems } from "@/lib/reference";
import { ValidationError } from "@/lib/tasks";

/** 画面から型を消す。{ ids: number[] }。消した中身を返す(取り消しで restore に渡す) */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const anonymous = anonymousWriteError(actor);
  if (anonymous) return NextResponse.json({ error: anonymous }, { status: 400 });
  const body = await req.json().catch(() => null);
  const ids = Array.isArray(body?.ids) ? body.ids : null;
  if (!ids || !ids.every((i: unknown) => Number.isInteger(i))) return NextResponse.json({ error: "ids(数の配列)を渡してください" }, { status: 400 });
  try {
    return NextResponse.json({ deleted: deleteReferenceItems(ids, actor) });
  } catch (err) {
    if (err instanceof ValidationError) return NextResponse.json({ error: err.message }, { status: 400 });
    throw err;
  }
}

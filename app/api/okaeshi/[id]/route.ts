import { NextRequest, NextResponse } from "next/server";
import { BOOKS, deleteRecord, OkaeshiInputError, updateRecord, type Book } from "@/lib/okaeshi/store";
import { humanOnly } from "@/lib/okaeshi/http";

export const dynamic = "force-dynamic";

const idOf = (v: string) => (/^\d{1,9}$/.test(v) ? Number(v) : null);

/** お返し帳の1件を直す(札を移す時は book を送る)。人間の画面だけ */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const id = idOf((await params).id);
  if (id === null) return NextResponse.json({ error: "not found" }, { status: 404 });
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const moveTo = typeof body?.book === "string" && (BOOKS as readonly string[]).includes(body.book) ? (body.book as Book) : undefined;
  try {
    return NextResponse.json({ record: updateRecord(id, body, { moveTo }) });
  } catch (e) {
    if (e instanceof OkaeshiInputError) return NextResponse.json({ error: e.message }, { status: e.message.includes("見つかりません") ? 404 : 400 });
    throw e;
  }
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const id = idOf((await params).id);
  if (id === null || !deleteRecord(id)) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ ok: true });
}

import { NextRequest, NextResponse } from "next/server";
import { humanOnly, idOf, inputError } from "@/lib/items/http";
import { addMark, deleteMark } from "@/lib/items/store";
import { todayStr } from "@/lib/tasks";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** 「やった」の1押し。タスクにしないでやった事を、日付だけ残す */
export async function POST(req: NextRequest, { params }: Ctx) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const id = idOf((await params).id);
  if (id === null) return NextResponse.json({ error: "not found" }, { status: 404 });
  const body = ((await req.json().catch(() => null)) ?? {}) as { date?: unknown; note?: unknown };
  try {
    return NextResponse.json({ mark: addMark(id, body, "human", todayStr()) });
  } catch (e) {
    return inputError(e);
  }
}

/** 押し間違えた「やった」を消す(?mark=番号) */
export async function DELETE(req: NextRequest, { params }: Ctx) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const id = idOf((await params).id);
  const mark = idOf(req.nextUrl.searchParams.get("mark") ?? "");
  if (id === null || mark === null || !deleteMark(id, mark)) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ ok: true });
}

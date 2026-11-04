import { NextRequest, NextResponse } from "next/server";
import { humanOnly } from "@/lib/lifeplan/http";
import { LifeplanInputError, listNotes, setNote } from "@/lib/lifeplan/store";

export const dynamic = "force-dynamic";

/** 10年ごとのメモを書く(空にすると消す)。人間の画面だけ */
export async function PUT(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const body = (await req.json().catch(() => null)) as { decade?: unknown; note?: unknown } | null;
  try {
    setNote(body?.decade, body?.note, new Date().toISOString());
    return NextResponse.json({ notes: listNotes() });
  } catch (e) {
    if (e instanceof LifeplanInputError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

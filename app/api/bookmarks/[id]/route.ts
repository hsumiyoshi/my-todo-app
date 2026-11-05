import { NextRequest, NextResponse } from "next/server";
import { humanOnly } from "@/lib/bookmarks/http";
import { BookmarkInputError, deleteBookmark, updateBookmark } from "@/lib/bookmarks/store";

export const dynamic = "force-dynamic";

const idOf = (v: string) => (/^\d{1,9}$/.test(v) ? Number(v) : null);

/** ブックマークの1件を直す。人間は、AIが足した物も直せる。人間の画面だけ */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const id = idOf((await params).id);
  if (id === null) return NextResponse.json({ error: "not found" }, { status: 404 });
  const body = await req.json().catch(() => null);
  try {
    return NextResponse.json({ bookmark: updateBookmark(id, body, "human") });
  } catch (e) {
    if (e instanceof BookmarkInputError) return NextResponse.json({ error: e.message }, { status: e.message.includes("見つかりません") ? 404 : 400 });
    throw e;
  }
}

/** 消す。消せるのは人間だけ(AIの道具には消す物を置かない) */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const id = idOf((await params).id);
  if (id === null || !deleteBookmark(id)) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ ok: true });
}

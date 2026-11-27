import { NextRequest, NextResponse } from "next/server";
import { humanOnly } from "@/lib/bookmarks/http";
import { addBookmark, BookmarkInputError, listBookmarks } from "@/lib/bookmarks/store";

export const dynamic = "force-dynamic";

/** ブックマーク(#518)の一覧。人間とAIが足した物を全部返す。人間の画面だけ(lib/bookmarks/http.ts) */
export async function GET(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  return NextResponse.json({ bookmarks: listBookmarks({ withTask: true }) });
}

/** 1件足す。同じ URL が既にあれば足さず、409 でその題名を返す */
export async function POST(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const body = await req.json().catch(() => null);
  try {
    const r = addBookmark(body, "human");
    if (r.existing) return NextResponse.json({ error: `このリンクは既にあります(「${r.bookmark.title}」)`, bookmark: r.bookmark }, { status: 409 });
    return NextResponse.json({ bookmark: r.bookmark });
  } catch (e) {
    if (e instanceof BookmarkInputError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

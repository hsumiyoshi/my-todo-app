import { NextRequest, NextResponse } from "next/server";
import { humanOnly } from "@/lib/lifeplan/http";
import { fetchKakeiDraft } from "@/lib/lifeplan/kakei";

export const dynamic = "force-dynamic";

/** 家計アプリから、お金の見通しの下書きを読む(#495)。人間の画面だけ。データベースには書かない */
export async function GET(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const r = await fetchKakeiDraft();
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status, headers: { "Cache-Control": "no-store" } });
  return NextResponse.json({ draft: r.draft }, { headers: { "Cache-Control": "no-store" } });
}

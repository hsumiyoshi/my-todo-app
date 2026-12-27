import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { getFrameSettings } from "@/lib/frames";
import { mindMap } from "@/lib/mindMap";

export const dynamic = "force-dynamic";

/** 頭の地図(#1744)。テーマの下に、話のまとまりと、思い出すための3行。人間の画面だけ */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "人間の画面だけで使えます" }, { status: 403 });
  const settings = getFrameSettings();
  return NextResponse.json({ themes: mindMap(settings), categories: settings.categories });
}

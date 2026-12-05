import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { dismissWelcome, welcomeCard } from "@/lib/welcomeBack";

/**
 * おかえりのまとめ(#1122 の A)。12時間以上あけて開いた時だけ、card を返す(出さない時は null)。
 * 人間の画面だけが使う(人間の画面の行き来と、触ったタスクから作るため)
 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  return NextResponse.json({ card: welcomeCard() });
}

/** まとめを閉じる。次に12時間以上あけて開くまで出さない */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  dismissWelcome();
  return NextResponse.json({ ok: true });
}

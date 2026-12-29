import { NextRequest, NextResponse } from "next/server";
import { favorKeyMatches } from "@/lib/favor/store";
import { stayStream } from "@/lib/favor/soon";

export const dynamic = "force-dynamic";

/** 「頼まれた」の中身を聞くまで、サーバーを眠らせないためのつながり(#1826)。サーバーが自分でつなぐ。中身は点だけ */
export async function GET(req: NextRequest) {
  if (!favorKeyMatches(req.headers.get("x-favor-key"))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return new NextResponse(stayStream(), { headers: { "content-type": "text/plain", "cache-control": "no-store" } });
}

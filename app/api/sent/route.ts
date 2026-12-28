import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { sentBefore } from "@/lib/sentOnce";

/**
 * POST { sendId }: 返事が切れた送りが、届いていたかを答える(#1794)。人間の画面だけが使う。
 * 届いていれば sent に前の返事、届いていなければ null。
 * upMs は、アプリが動き出してからの時間。送りより後に動き出していたら、覚えを失っているので、届いたかは分からない
 */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { sendId?: unknown } | null;
  return NextResponse.json({ sent: await sentBefore(body?.sendId), upMs: Math.round(process.uptime() * 1000) }, { headers: { "Cache-Control": "no-store" } });
}

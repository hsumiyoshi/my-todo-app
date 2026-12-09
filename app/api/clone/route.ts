import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { kickWeekly } from "@/lib/clone/run";
import { cloneState } from "@/lib/clone/state";

export const dynamic = "force-dynamic";

/**
 * クローン(#1261)の画面。人間の画面だけが読む(AI の鍵は 403)。
 * 返す物: やりたい事(案・決めた物・外した物)・決まり(案・採った物)・前のふり返り・動いた記録・動いているか・次の週の回の時刻。
 * 週の回の時が来ていれば、ここで動かし始める(サーバーが眠っていて、タイマーが動かなかった時のため)
 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "クローンの画面は、人間だけが読みます" }, { status: 403 });
  kickWeekly();
  return NextResponse.json(cloneState());
}

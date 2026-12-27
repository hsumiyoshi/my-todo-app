import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { activityFeed } from "@/lib/tasks";
import { nightHold } from "@/lib/night";

export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const limit = Math.min(Number(req.nextUrl.searchParams.get("limit")) || 100, 200);
  // after=番号: その番号より後の行だけ(ベルの15秒ごとの取得。#457)
  const after = Math.max(0, Math.floor(Number(req.nextUrl.searchParams.get("after")) || 0));
  const activity = activityFeed(limit, after);
  // 夜の間に AI が書いた物は、人間の画面には朝7時まで出さない(#1748)。ベルを開き直すと、朝には全部出る
  const night = actor === "human" ? nightHold() : null;
  const from = night && new Date(night.fromMs).toISOString();
  return NextResponse.json({ activity: from ? activity.filter((a) => !(a.actor.startsWith("ai:") && a.createdAt >= from)) : activity });
}

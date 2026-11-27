import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { unseenAlerts } from "@/lib/urgent";

/** 人間がまだ「見た」を押していない急ぎの知らせ(#877)。画面の一番上の赤い帯が読む */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({ alerts: unseenAlerts() });
}

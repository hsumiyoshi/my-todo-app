import { NextRequest, NextResponse } from "next/server";
import { humanOnly } from "@/lib/voice/http";
import { omiSyncStatus, syncOmi } from "@/lib/voice/omiApi";

export const dynamic = "force-dynamic";

/**
 * Omi の開発者API から、今すぐ取り込む(#1131 の B)。人間の画面だけ。
 * ふだんは毎時の cron が取り込む。押し続けても、10分に1回しか Omi に問い合わせない
 */
export async function POST(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const result = await syncOmi({ manual: true });
  return NextResponse.json({ result, sync: omiSyncStatus() });
}

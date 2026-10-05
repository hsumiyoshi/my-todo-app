import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { vapidPublicKey } from "@/lib/push";

/** Web Push購読用のVAPID公開鍵。未設定ならプッシュ機能は無効 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({ key: vapidPublicKey() });
}

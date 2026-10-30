import { NextRequest, NextResponse } from "next/server";
import { humanOnly } from "@/lib/voice/http";
import { rotateWebhookKey, webhookKey } from "@/lib/voice/store";

export const dynamic = "force-dynamic";

/** Omi アプリに貼る送り先の鍵(#398)。人間の画面だけ。URL は画面が組み立てる */
export async function GET(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  return NextResponse.json({ key: webhookKey() });
}

/** 鍵を作り直す(前の鍵で送られた物は断る) */
export async function POST(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  return NextResponse.json({ key: rotateWebhookKey() });
}

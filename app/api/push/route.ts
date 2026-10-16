import { NextRequest, NextResponse } from "next/server";
import { sameOrigin } from "@/lib/http";
import { deleteSubscription, saveSubscription, vapidPublicKey } from "@/lib/push";

/** 通知の公開鍵(無ければ通知は使えない) */
export async function GET() {
  return NextResponse.json({ publicKey: vapidPublicKey() });
}

/** この端末の通知を受け付ける */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req.headers)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const body = await req.json().catch(() => null);
  const endpoint = body?.endpoint;
  const p256dh = body?.keys?.p256dh;
  const auth = body?.keys?.auth;
  if (typeof endpoint !== "string" || !endpoint.startsWith("https://") || typeof p256dh !== "string" || typeof auth !== "string") {
    return NextResponse.json({ error: "購読の形が違います" }, { status: 400 });
  }
  saveSubscription(endpoint, p256dh, auth);
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest) {
  if (!sameOrigin(req.headers)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const body = await req.json().catch(() => null);
  if (typeof body?.endpoint === "string") deleteSubscription(body.endpoint);
  return NextResponse.json({ ok: true });
}

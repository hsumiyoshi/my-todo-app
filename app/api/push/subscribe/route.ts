import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { deleteSubscription, listSubscriptions, saveSubscription, subscriptionError } from "@/lib/push";

/** 通知の届け先を足す・外すのは人間だけ(鍵を持つAIが、通知の中身を外へ流せないように。#329) */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const body = await req.json().catch(() => null);
  const endpoint = body?.endpoint;
  const p256dh = body?.keys?.p256dh;
  const auth = body?.keys?.auth;
  if (typeof endpoint !== "string" || typeof p256dh !== "string" || typeof auth !== "string") {
    return NextResponse.json({ error: "invalid subscription" }, { status: 400 });
  }
  const invalid = subscriptionError(endpoint, listSubscriptions().length);
  if (invalid) return NextResponse.json({ error: invalid }, { status: 400 });
  saveSubscription(endpoint, p256dh, auth);
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const body = await req.json().catch(() => null);
  if (typeof body?.endpoint !== "string") {
    return NextResponse.json({ error: "endpoint required" }, { status: 400 });
  }
  deleteSubscription(body.endpoint);
  return NextResponse.json({ ok: true });
}

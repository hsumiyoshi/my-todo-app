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
  // 端末が自分の届け先を送り直す時(#1122)は、上限の数に自分を数えない(10か所ある時に、送り直しを断っていた)
  const subs = listSubscriptions();
  const known = subs.some((s) => s.endpoint === endpoint);
  const invalid = subscriptionError(endpoint, known ? subs.length - 1 : subs.length);
  if (invalid) return NextResponse.json({ error: invalid }, { status: 400 });
  const result = saveSubscription(endpoint, p256dh, auth);
  return NextResponse.json({ ok: true, result });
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

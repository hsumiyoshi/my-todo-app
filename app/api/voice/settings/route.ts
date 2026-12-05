import { NextRequest, NextResponse } from "next/server";
import { ValidationError } from "@/lib/tasks";
import { humanOnly } from "@/lib/voice/http";
import { clearOmiKey, omiKeyInfo, omiSyncStatus, setOmiKey, syncOmi } from "@/lib/voice/omiApi";
import { rotateWebhookKey, webhookKey } from "@/lib/voice/store";

export const dynamic = "force-dynamic";

/**
 * Omi アプリに貼る送り先の鍵(#398)と、Omi の開発者API の鍵の有無・取り込みの記録(#1131)。人間の画面だけ。URL は画面が組み立てる。
 * 開発者API の鍵の文字は返さない(入っているか・いつ入れたかだけ)
 */
export async function GET(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  return NextResponse.json({ key: webhookKey(), omi: { key: omiKeyInfo(), sync: omiSyncStatus() } });
}

/** 送り先の鍵を作り直す(前の鍵で送られた物は断る) */
export async function POST(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  return NextResponse.json({ key: rotateWebhookKey() });
}

/**
 * Omi の開発者API の鍵を入れる({ omiKey: "omi_dev_..." })・外す({ omiKey: null })。
 * 入れたら、すぐ1回取り込む(鍵が効くかを、その場で画面に出すため)
 */
export async function PUT(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const body = (await req.json().catch(() => null)) as { omiKey?: unknown } | null;
  if (!body || !("omiKey" in body)) return NextResponse.json({ error: "omiKey を送ってください" }, { status: 400 });
  try {
    if (body.omiKey === null) {
      clearOmiKey();
    } else {
      setOmiKey(body.omiKey);
      await syncOmi({ manual: true });
    }
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
  return NextResponse.json({ omi: { key: omiKeyInfo(), sync: omiSyncStatus() } });
}

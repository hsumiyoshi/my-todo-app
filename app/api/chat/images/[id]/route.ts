import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { chatImage } from "@/lib/chat/images";

type Params = { params: Promise<{ id: string }> };

/**
 * 受付のチャットに添えた写真の中身(#1177)。人間の画面だけが使う(AI の鍵は断る。受付の話は人間と受付の間の物)。
 * ID は写真ごとに変わらないので、端末に長く置いてよい
 */
export async function GET(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const img = chatImage((await params).id);
  if (!img) return NextResponse.json({ error: "not found" }, { status: 404 });
  return new NextResponse(new Uint8Array(img.data), {
    headers: {
      "Content-Type": img.mime,
      "Content-Length": String(img.bytes),
      "Cache-Control": "private, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

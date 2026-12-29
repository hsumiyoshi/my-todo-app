import { NextRequest, NextResponse } from "next/server";
import { humanOnly } from "@/lib/favor/http";
import { itemPhoto } from "@/lib/favor/store";

/** 頼み事に渡された写真(#1826)。人間の画面だけ */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const photo = itemPhoto(Number((await params).id) || 0);
  if (!photo) return NextResponse.json({ error: "not found" }, { status: 404 });
  return new NextResponse(new Uint8Array(photo.data), { headers: { "content-type": photo.mime, "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff" } });
}

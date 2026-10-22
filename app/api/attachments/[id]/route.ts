import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { getAttachment } from "@/lib/attachments";
import { track } from "@/lib/security";

type Params = { params: Promise<{ id: string }> };

/** タスクに付けた写真の中身(#239)。ID は写真ごとに変わらないので、端末に長く置いてよい */
export async function GET(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const id = (await params).id;
  const a = getAttachment(id);
  if (!a) return NextResponse.json({ error: "not found" }, { status: 404 });
  // 写真は郵便物や書類なので、AIの鍵で読んだ時は残す(人間が画面で見る分は数が多いので残さない。#329)
  if (actor !== "human") track("attachment", { headers: req.headers, actor, detail: id });
  return new NextResponse(new Uint8Array(a.data), {
    headers: {
      "Content-Type": a.mime,
      "Content-Length": String(a.bytes),
      "Cache-Control": "private, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { chatFile } from "@/lib/chat/files";
import { smallFileResponse } from "@/lib/fileResponse";

type Params = { params: Promise<{ id: string }> };

/** 秘書の窓に添えたファイルの中身(#1794)。人間の画面だけが使う(AI の鍵は断る。写真と同じ) */
export async function GET(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const f = chatFile((await params).id);
  return f ? smallFileResponse(req, f) : NextResponse.json({ error: "not found" }, { status: 404 });
}

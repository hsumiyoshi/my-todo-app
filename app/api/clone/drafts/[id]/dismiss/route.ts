import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { dismissDraft } from "@/lib/clone/outcome";

export const dynamic = "force-dynamic";

/** 秘書の案を消す(#1625)。人間だけ(AI の鍵は 403)。もう選んだ・閉じた案は 409 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "秘書の案を消すのは、人間だけです" }, { status: 403 });
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "下書きの番号が違います" }, { status: 400 });
  if (!dismissDraft(id, new Date().toISOString())) return NextResponse.json({ error: "この案は、もう閉じています" }, { status: 409 });
  return NextResponse.json({ ok: true });
}

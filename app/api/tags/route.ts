import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { topTags } from "@/lib/tasks";

/** 未完了タスクの使用頻度上位タグ(サイドバーのピン留め用) */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({ tags: topTags() });
}

import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { listAutoApproved, listUnreviewed } from "@/lib/tasks";

/** 検収キュー: AIが完了にして人間が未検収のタスク */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({ tasks: listUnreviewed(), autoApproved: listAutoApproved() });
}

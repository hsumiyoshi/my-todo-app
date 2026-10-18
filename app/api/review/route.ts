import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { listAutoApproved, listUnreviewed } from "@/lib/tasks";

/** 人間が選ぶ前の報告: AIが完了にして、人間がまだ「完了にする」などを選んでいないタスク(#268)。autoApproved は前の自動承認の記録 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({ tasks: listUnreviewed(), autoApproved: listAutoApproved() });
}

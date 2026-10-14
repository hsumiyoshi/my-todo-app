import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { runningPlans } from "@/lib/plans";

/** ホームの「走っている計画」(サブタスクを持ち、済んでいない段が残る親タスク) */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({ plans: runningPlans() });
}

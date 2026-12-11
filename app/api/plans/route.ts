import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { runningPlans } from "@/lib/plans";
import { plansWithChief } from "@/lib/chief/view";

/**
 * ホームの「走っている計画」(サブタスクを持ち、済んでいない段が残る親タスク)。
 * 計画ごとに、今の詰まり(#1348)・候補・解けた詰まりを chief に足す。AI の鍵でも読める(決める・外すのは人間だけ)
 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({ plans: plansWithChief(runningPlans()) });
}

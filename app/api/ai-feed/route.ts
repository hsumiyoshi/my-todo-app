import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { aiFeed } from "@/lib/aiFeed";

/** AI画面(/ai)の材料: 呼び名のあるAIごとの、最近のやりとり(#196) */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({ columns: aiFeed() });
}

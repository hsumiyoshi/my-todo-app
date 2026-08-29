import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { staleTasks, STALE_KIND_LABELS } from "@/lib/tasks";

/** 停滞レーダー: 動かすべきなのに止まっているタスク */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const items = staleTasks().map((s) => ({ ...s, label: STALE_KIND_LABELS[s.kind] }));
  return NextResponse.json({ stale: items });
}

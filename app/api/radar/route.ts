import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import {
  listNeedsResponse,
  listRejectedOpen,
  staleTasks,
  STALE_BUNDLE,
  STALE_BUNDLE_LABELS,
  STALE_KIND_LABELS,
} from "@/lib/tasks";

/**
 * 停滞レーダー + AIセッション向けの帰り道
 * (差し戻されたタスク・人間コメントに未応答のタスク)
 */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const items = staleTasks().map((s) => ({
    ...s,
    label: STALE_KIND_LABELS[s.kind],
    bundle: STALE_BUNDLE[s.kind],
    bundleLabel: STALE_BUNDLE_LABELS[STALE_BUNDLE[s.kind]],
  }));
  return NextResponse.json({
    stale: items,
    rejected: listRejectedOpen(),
    needsResponse: listNeedsResponse(),
  });
}

import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import {
  listNeedsResponse,
  listRejectedOpen,
  listTasks,
  maybePromoteScheduled,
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
  // 浮上・共有プールへの戻しを先に回す(戻す直前の停滞が初回表示だけ一瞬出るのを防ぐ)
  maybePromoteScheduled();
  const items = staleTasks().map((s) => ({
    ...s,
    label: STALE_KIND_LABELS[s.kind],
    bundle: STALE_BUNDLE[s.kind],
    bundleLabel: STALE_BUNDLE_LABELS[STALE_BUNDLE[s.kind]],
  }));
  // 共有プールで順番待ちのAI委任(止まっているのではないので停滞とは別に件数だけ)
  const today = new Date().toLocaleDateString("sv-SE");
  const aiQueue = listTasks({ assigneeType: "ai", statuses: ["todo"] }).filter(
    (t) => !t.assigneeId && !t.claimedBy && !(t.scheduledDate && t.scheduledDate > today)
  ).length;
  return NextResponse.json({
    aiQueue,
    stale: items,
    rejected: listRejectedOpen(),
    needsResponse: listNeedsResponse(),
  });
}

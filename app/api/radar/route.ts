import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { queueLengthOf } from "@/lib/aiView";
import {
  listTasks,
  maybePromoteScheduled,
  staleTasks,
  STALE_BUNDLE,
  STALE_BUNDLE_LABELS,
  STALE_KIND_LABELS,
} from "@/lib/tasks";

/**
 * 停滞レーダー。ホームの帯は #1781 でやめた(候補・待ちの日数・週次レビューで見る)。数えた物を読む口として残す。
 * AIセッション向けの帰り道(差し戻し・未応答)は start_session が lib/aiView.ts で返す。
 * ここで別に計算すると、判定が2か所に分かれてずれる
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
  const aiQueue = queueLengthOf(listTasks({ assigneeType: "ai", statuses: ["todo"] }));
  return NextResponse.json({ aiQueue, stale: items });
}

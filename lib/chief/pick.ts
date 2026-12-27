/**
 * 計画ごとの今の詰まりを、秘書が選ぶ(#1754)。毎時の仕事(lib/chief/hourly.ts)と、人間が「違う」を押した後に呼ぶ。Claude API は使わない。
 *
 * - 選ぶのは、止まっている段(lib/chief/stall.ts)のうち、後ろでいちばん多く待たせている物。前の段を待つ物は選ばない
 * - 止まっている段の無い計画には、印を付けない。また動き出した物は、印を外す
 * - 人間が自分で決めた詰まりは、済むまで替えない
 */
import { runningPlans, type RunningPlan } from "../plans";
import { activeBottlenecks, activeRowsOfPlan, addBottleneck, endBottleneck, refreshBottleneck, resolveFinished } from "./bottleneck";
import { stalledTasks, type Stalled } from "./stall";

/** 選んだ数と、外した数を返す */
export function pickBottlenecks(now = new Date(), plans: RunningPlan[] = runningPlans(), stalled: Stalled[] = stalledTasks(now, plans)): { set: number; moved: number } {
  resolveFinished(now);
  const seen = new Set<number>();
  let set = 0;
  let moved = 0;
  const free = stalled.filter((s) => s.turn !== "waiting");
  for (const plan of plans) {
    const rows = activeRowsOfPlan(plan);
    for (const r of rows) seen.add(r.id);
    if (rows.some((r) => r.setBy === "human")) continue;
    const mine = free.filter((s) => plan.steps.some((x) => x.id === s.task.id));
    const kept = rows.find((r) => mine.some((s) => s.task.id === r.taskId));
    for (const r of rows) {
      if (r === kept) continue;
      endBottleneck(r.id, "moved", now);
      moved++;
    }
    if (kept) {
      refreshBottleneck(kept, plan, mine.find((s) => s.task.id === kept.taskId)!.line);
      continue;
    }
    const best = [...mine].sort((a, b) => b.facts.behind - a.facts.behind || b.score - a.score)[0];
    if (!best) continue;
    seen.add(addBottleneck(plan, best.task.id, "chief", best.line, now).id);
    set++;
  }
  // 計画が無くなった(段が減って計画と数えなくなった)物の印も外す
  for (const b of activeBottlenecks()) {
    if (b.setBy !== "chief" || seen.has(b.id)) continue;
    endBottleneck(b.id, "moved", now);
    moved++;
  }
  return { set, moved };
}

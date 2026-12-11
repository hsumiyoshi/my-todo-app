/**
 * 秘書長の作る順の3(#1348)の、毎時の仕事。毎時の仕事(lib/reminderJob.ts)から呼ぶ。Claude API は使わない。
 * 1. 解けた詰まりを閉じ、今の詰まりをつつく(lib/chief/nudge.ts)
 * 2. 家族と決める事の詰まりで、2回つついても動かない物に「家族に聞く」の札を出す(lib/chief/propose.ts)
 * Claude API を使う具体提案は、クローンの毎時の回(lib/clone/run.ts の kickHourly)が後ろで動かす
 */
import { runningPlans } from "../plans";
import { runChiefNudges } from "./nudge";
import { proposeFamilyCards } from "./propose";

export function runChiefHourly(now = new Date()): { nudges: number; family: number } {
  const plans = runningPlans();
  const nudges = runChiefNudges(now, plans);
  const family = proposeFamilyCards(now, plans);
  return { nudges: nudges.length, family: family.length };
}

/**
 * 秘書の、止まったタスクの毎時の仕事(#1754)。毎時の仕事(lib/reminderJob.ts)から呼ぶ。Claude API は使わない。
 * 1. 計画ごとの今の詰まりを選び直す(lib/chief/pick.ts)
 * 2. 夕方から、担当の AI に訳を聞く(lib/chief/consult.ts)
 * 3. 朝に聞く物が無ければ、「無い」と残す。残さないと、昼に1件止まった時に、昼から報告が出る(報告は朝の1回だけ)
 * Claude API を使う朝の報告は、秘書の毎時の回(lib/clone/run.ts の kickHourly)が後ろで動かす
 */
import { runningPlans } from "../plans";
import { askConsults } from "./consult";
import { pickBottlenecks } from "./pick";
import { tokyoDay } from "../chat/time";
import { hasReport, saveReport, stallQueue } from "./stallReport";
import { STALL_MAKE_HOUR } from "./stallRules";
import { stalledTasks } from "./stall";

const tokyoHour = (d: Date) => Number(d.toLocaleString("en-US", { timeZone: "Asia/Tokyo", hour: "2-digit", hourCycle: "h23" }));

export function runChiefHourly(now = new Date()): { set: number; moved: number; asked: number } {
  const plans = runningPlans();
  const stalled = stalledTasks(now, plans);
  const picked = pickBottlenecks(now, plans, stalled);
  if (tokyoHour(now) >= STALL_MAKE_HOUR && !hasReport(tokyoDay(now))) {
    const q = stallQueue(now, stalled);
    if (!q.ask.length) saveReport(q, [], { runId: null, note: null }, now);
  }
  return { ...picked, asked: askConsults(stalled, now).length };
}

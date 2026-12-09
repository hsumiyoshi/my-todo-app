/**
 * クローン(#1261)の画面に返す形。GET /api/clone と、人間の操作の後の返事が使う
 */
import { monthSpend, monthStart, spendSince } from "../chat/cost";
import { chatKeyInfo } from "../chat/settings";
import { CLONE_RESERVE_USD, weeklyDue } from "./run";
import { lastReview, listNotes, listRuns, listWants, pendingCount, WANT_TEXT_MAX } from "./store";

export function cloneState(now = new Date()) {
  const review = lastReview();
  const due = weeklyDue(now);
  const spend = monthSpend(now);
  return {
    wants: { proposed: listWants("proposed"), decided: listWants("decided"), dropped: listWants("dropped") },
    notes: { proposed: listNotes("proposed"), adopted: listNotes("adopted", 1000) },
    /** いちばん新しい、うまくいったふり返り(まとめと、その時に数えた数) */
    lastReview: review ? { at: review.startedAt, summary: review.summary, stats: review.stats } : null,
    runs: listRuns(),
    running: due.busy,
    nextWeeklyAt: due.nextAt,
    /** 人間がまだ見ていない案の数(やりたい事と決まり) */
    pending: pendingCount(),
    /** 鍵が入っているか(文字は返さない) */
    keySet: chatKeyInfo().set,
    /** 今月の費用(受付と合わせた額と、そのうちクローンの額)と上限 */
    spend: { usd: spend.usd, cloneUsd: spendSince("clone", monthStart(now).toISOString()), cap: spend.cap, reserve: CLONE_RESERVE_USD },
    limits: { text: WANT_TEXT_MAX },
  };
}
export type CloneState = ReturnType<typeof cloneState>;

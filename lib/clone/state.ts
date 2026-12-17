/**
 * 秘書の画面(#1261 のクローンの画面。#1371 で「秘書」にまとめた)に返す形。GET /api/clone と、人間の操作の後の返事が使う
 */
import { cloneMonthlyCap, monthSpend, monthStart, spendSince } from "../chat/cost";
import { chatKeyInfo, secretaryName, SECRETARY_NAME_MAX } from "../chat/settings";
import { asksContinue, CLONE_RESERVE_USD, weeklyDue } from "./run";
import { growthWeeks } from "./growth";
import { weekDone } from "./week";
import { triageCounts } from "./triage";
import { lastReview, listNotes, listRuns, listWants, pendingCount, WANT_TEXT_MAX } from "./store";
import { DRAFT_TEXT_MAX, expireDrafts, kindStats, listCloneAnswers, OFFER_USED, OFFER_WINDOW, REJECT_TEXT_MAX } from "./drafts";
import { ASKS_DAY_MS, ASKS_OPEN_MAX, asksCreatedSince, asksRoom, asksStoppedToday, openAskCount, recentAsks } from "./asks";
import { chiefKindStats, CHIEF_OFFER_USED, CHIEF_OFFER_WINDOW } from "../chief/cards";
import { nudgeCounts } from "../chief/nudge";
import { chiefCardCounts, chiefLog } from "../chief/log";

export function cloneState(now = new Date()) {
  const review = lastReview();
  const due = weeklyDue(now);
  const spend = monthSpend(now);
  // ほかの形で閉じた物の下書きを、先に閉じる(数を正しくする)
  expireDrafts(now);
  const kinds = kindStats(now);
  const chiefKinds = chiefKindStats(now);
  const cloneUsd = spendSince("clone", monthStart(now).toISOString());
  const cloneCap = cloneMonthlyCap();
  // 今週はいつも先頭に出る(lib/clone/growth.ts の growthWeeks)
  const growth = growthWeeks(now);
  const triage = triageCounts(now);
  return {
    /** 秘書の呼び名(#1371)。画面の題と名前に出す。人間が変えられる */
    name: secretaryName(),
    nameMax: SECRETARY_NAME_MAX,
    /** 育ちの記録(#1371)。新しい週から。覚えた決まり・合った割合と前の週との差・任された種類・今週わかった事 */
    growth,
    /** 秘書の今週(#1486)。今週(育ちの記録の先頭の週)に秘書がした事の数 */
    week: weekDone(growth[0].from, growth[0].to),
    /** 日付なしの仕分けの下書き(#1485)で、あなたが答えていない行の数。答えるのはホームの「日付なし」 */
    triagePending: triage.week + triage.later + triage.ai + triage.drop,
    wants: { proposed: listWants("proposed"), decided: listWants("decided"), dropped: listWants("dropped") },
    notes: { proposed: listNotes("proposed"), adopted: listNotes("adopted", 1000) },
    /** いちばん新しい、うまくいったふり返り(まとめと、その時に数えた数) */
    lastReview: review ? { at: review.startedAt, summary: review.summary, stats: review.stats } : null,
    runs: listRuns(),
    running: due.busy,
    nextWeeklyAt: due.nextAt,
    /** 人間がまだ見ていない案の数(やりたい事と決まり)と、「任せますか」の数(秘書長の振り分け・順番決めも。#1348) */
    pending: pendingCount() + kinds.filter((k) => k.offer).length + chiefKinds.filter((k) => k.offer).length,
    /** 段2・段3: 種類ごとの数・任せているか・「任せますか」 */
    kinds,
    offers: kinds.filter((k) => k.offer),
    /** 人間が選ぶ前の下書きの数 */
    pendingDrafts: kinds.reduce((n, k) => n + k.pending, 0),
    /** クローンが答えた物(新しい順)。人間が「違う」を押した物は wrongAt が付く(#1336) */
    answers: listCloneAnswers(),
    /**
     * 秘書からの質問(#1336・#1371)。答えていない数・この24時間に作った数・今作れる数・答えていない数の上限・
     * 今日はここまでか・答え終えた後に続けて聞くか(秘書がまだ確かめたい事を残しているか)・新しい10件。1日の数は決めない
     */
    asks: {
      open: openAskCount(),
      made24h: asksCreatedSince(new Date(now.getTime() - ASKS_DAY_MS).toISOString()),
      room: asksRoom(now),
      openMax: ASKS_OPEN_MAX,
      stoppedToday: asksStoppedToday(now),
      chain: asksContinue(now),
      recent: recentAsks(10),
    },
    /**
     * 秘書長がした事(#1348)。任せる種類(振り分け・順番決め)と「任せますか」・つついた数・札の数・新しい20件。
     * どれにも印を付け、つつきと秘書長が当てた札には「違う」を出す
     */
    chief: {
      kinds: chiefKinds,
      offers: chiefKinds.filter((k) => k.offer),
      nudges: nudgeCounts(now),
      cards: chiefCardCounts(),
      log: chiefLog(20),
      offerWindow: CHIEF_OFFER_WINDOW,
      offerUsed: CHIEF_OFFER_USED,
    },
    /** 鍵が入っているか(文字は返さない) */
    keySet: chatKeyInfo().set,
    /** 今月の費用(受付と合わせた額と、そのうちクローンの額)と上限。cloneCap はクローンだけの上限 */
    spend: {
      usd: spend.usd,
      cloneUsd,
      cap: spend.cap,
      reserve: CLONE_RESERVE_USD,
      cloneCap,
      /** どちらかの上限に近く、回(下書きと答えも)を止めている */
      stopped: spend.usd + CLONE_RESERVE_USD > spend.cap || cloneUsd + CLONE_RESERVE_USD > cloneCap,
    },
    limits: { text: WANT_TEXT_MAX, draftText: DRAFT_TEXT_MAX, rejectText: REJECT_TEXT_MAX, offerWindow: OFFER_WINDOW, offerUsed: OFFER_USED },
  };
}
export type CloneState = ReturnType<typeof cloneState>;

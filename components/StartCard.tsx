"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { Nudges } from "@/lib/nudges";
import { REFRESH_EVENT } from "./QuickAdd";
import { QUICKADD_OPEN_EVENT } from "./QuickAddDialog";
import { markStartLater, startHidden } from "./startState";

/** 「N日ぶりです」と出す日数。毎日開いている時は出さない */
const AWAY_DAYS = 3;

/**
 * ホームの先頭の「今日の始め」のカード(#359)。締切超過・今日の候補・Inbox の数と、運用の点検を出し、
 * 「始める」で今日の始め(/start)へ送る。今日済ませたら出さない。「後で」は3時間だけ隠す。
 * compact はホーム以外の画面の上に出す1行(運用の点検は出さない)
 */
export default function StartCard({ compact = false }: { compact?: boolean }) {
  const [nudges, setNudges] = useState<Nudges | null>(null);
  // 端末に覚えた「済ませた・後で」を読むまでは出さない(一瞬出て消えるのを避ける)
  const [hidden, setHidden] = useState(true);

  const load = useCallback(async () => {
    setHidden(startHidden());
    try {
      const res = await fetch("/api/nudges");
      if (res.ok) setNudges((await res.json()) as Nudges);
    } catch {
      // 読めなければカードを出さない(一覧はそのまま使える)
    }
  }, []);
  useEffect(() => {
    void load();
    const onVisible = () => {
      if (!document.hidden) void load();
    };
    window.addEventListener(REFRESH_EVENT, load);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener(REFRESH_EVENT, load);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);

  if (hidden || !nudges) return null;
  const flow = nudges.overdue + nudges.picks + nudges.inbox;
  const later = () => {
    markStartLater();
    setHidden(true);
  };
  if (compact) {
    if (flow === 0) return null;
    const parts = [
      nudges.overdue > 0 && `締切超過 ${nudges.overdue}`,
      nudges.picks > 0 && `今日の候補 ${nudges.picks}`,
      nudges.inbox > 0 && `Inbox ${nudges.inbox}`,
    ].filter(Boolean);
    return (
      <section className="start-card compact" aria-label="今日の始め">
        <span className="start-card-title">今日の始め</span>
        <span className="start-card-counts">{parts.join(" ・ ")}</span>
        <Link href="/start" className="btn primary start-card-go">
          始める
        </Link>
        <button type="button" className="link-btn start-card-later" onClick={later}>
          後で
        </button>
      </section>
    );
  }
  if (flow === 0 && !nudges.weeklyGap && !nudges.captureDrop) return null;
  return (
    <section className="start-card" aria-label="今日の始め">
      <div className="start-card-head">
        <span className="start-card-title">今日の始め</span>
        {nudges.lastSeenDaysAgo !== null && nudges.lastSeenDaysAgo >= AWAY_DAYS && (
          <span className="start-card-away">{nudges.lastSeenDaysAgo}日ぶりです</span>
        )}
        <button type="button" className="link-btn start-card-later" onClick={later}>
          後で
        </button>
      </div>
      <ul className="start-card-items">
        {nudges.overdue > 0 && (
          <li>
            締切超過・持ち越し <b>{nudges.overdue}件</b> を決め直す
          </li>
        )}
        {nudges.picks > 0 && (
          <li>
            今日やる物を選ぶ(候補 <b>{nudges.picks}件</b>)
          </li>
        )}
        {nudges.inbox > 0 && (
          <li>
            Inbox <b>{nudges.inbox}件</b> を整理する{nudges.inboxOld > 0 && `(7日より古い物 ${nudges.inboxOld}件)`}
          </li>
        )}
        {nudges.weeklyGap && (
          <li className="start-card-nudge">
            {nudges.weeklyGap.days === null ? "週次レビューを、まだ一度もしていません。" : `週次レビューを ${nudges.weeklyGap.days}日 していません。`}
            <Link href="/weekly" className="link-btn">
              始める
            </Link>
          </li>
        )}
        {nudges.captureDrop && (
          <li className="start-card-nudge">
            この7日の書き出しは {nudges.captureDrop.week}件です(いつもは週 {nudges.captureDrop.usual}件)。
            <button type="button" className="link-btn" onClick={() => window.dispatchEvent(new CustomEvent(QUICKADD_OPEN_EVENT))}>
              書き出す
            </button>
          </li>
        )}
      </ul>
      {flow > 0 && (
        <Link href="/start" className="btn primary start-card-go">
          始める
        </Link>
      )}
    </section>
  );
}

/**
 * ホーム以外の画面の上に出す1行の「今日の始め」(#359)。アプリはホームでなく、前に開いていた画面
 * (Todo・AI など)で開くことが多く、ホームのカードだけでは目に入らなかった。
 * 判断の画面(今日の始め・週次レビュー・Inbox 整理・写真の取り込み)とタスクの画面には出さない
 */
const NO_BANNER = /^\/(start|weekly|process|capture|security|tasks\/.*)?$/;

export function StartBanner() {
  const pathname = usePathname();
  if (NO_BANNER.test(pathname)) return null;
  return <StartCard compact />;
}

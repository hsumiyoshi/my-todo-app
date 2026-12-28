"use client";

import { useCallback, useEffect, useState } from "react";
import { REFRESH_EVENT } from "./QuickAdd";
import { openMiles } from "./taskActions";
import { usePolling } from "./usePolling";
import { PHONE_MQ } from "./phone";
import { useHomeFold } from "./useHomeFold";
import { planCountLabel } from "@/lib/homeFold";
import { asksOf, md, weekSummary } from "@/lib/milestoneRules";
import { dayOf } from "@/lib/todayThree";
import { themeCounts } from "@/lib/todayMarkRules";
import { useToday } from "./todayData";
import type { ApiTask } from "./types";
import PlansStrip, { type RunningPlan } from "./PlansStrip";
import { useWeekView, WeekPlans } from "./WeekMiles";
import type { ThreeOverview } from "@/lib/three/overview";

/**
 * 今週と今年の目標のカード(#730 のうち、目標の部分)。ホームとAI画面の上に出す。
 * 今週の目標は、計画の節目から自動で出す(#1776。中身は components/WeekMiles.tsx)。前は週の始めに、テーマごとに
 * 候補から選ぶか書いていた。人間は毎週の入力をやめ、計画に節目を持たせる形を選んだ。
 * 今年の目標は、前と同じくテーマごとに1行で残す(書くのはライフプランの画面)。
 * 今日の3つと夜の「今日をしめる」は #1477 でやめた。サーバーの口(/api/three)と、これまでの記録は消さずに残した
 */

const read = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const write = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    // 覚えられない時は、この画面の中だけ
  }
};

/** 画面の時計で、今日の日付と夜かどうかを決める。1分ごとに見直す(22時・4時を跨いだら読み直す) */
function useDay() {
  const [day, setDay] = useState<{ date: string; evening: boolean } | null>(null);
  useEffect(() => {
    const tick = () =>
      setDay((cur) => {
        const next = dayOf(new Date());
        return cur && cur.date === next.date && cur.evening === next.evening ? cur : next;
      });
    tick();
    const id = setInterval(tick, 60_000);
    return () => clearInterval(id);
  }, []);
  return day;
}

function useThree(active = true) {
  const day = useDay();
  const [data, setData] = useState<ThreeOverview | null>(null);
  // 読めなかった事(#1483)。ホームでは、目標を読めない間も走っている計画は出す
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    if (!day || !active) return;
    try {
      const r = await fetch(`/api/three?date=${day.date}&evening=${day.evening ? 1 : 0}`);
      if (r.ok) setData((await r.json()) as ThreeOverview);
      setFailed(!r.ok);
    } catch {
      // つながらない時は、前に読んだ物のまま
      setFailed(true);
    }
  }, [day, active]);
  useEffect(() => {
    void load();
    window.addEventListener(REFRESH_EVENT, load);
    return () => window.removeEventListener(REFRESH_EVENT, load);
  }, [load]);
  usePolling(load, 60_000);
  const fresh = data && day && data.date === day.date && data.evening === day.evening ? data : null;
  return { data: fresh, failed, reload: load };
}

/** 今年の目標。テーマごとに1行。ホームでは、テーマの今日やるの数を添える(#1483・#1524) */
function YearRows({ d, today }: { d: ThreeOverview; today?: ApiTask[] | null }) {
  const rows = d.themes.flatMap((theme) => {
    const year = d.yearGoals.find((g) => g.category === theme.id);
    return year ? [{ theme, year }] : [];
  });
  if (!rows.length) return null;
  // 読み込む前(null)は、数を出さない
  const counts = today ? themeCounts(today) : null;
  return (
    <dl className="three-goals" aria-label="今年の目標">
      {rows.map(({ theme, year }) => {
        const c = counts?.[theme.id];
        return (
          <div key={theme.id} className="three-goals-row" data-theme={theme.id}>
            <dt className="three-goals-theme">{theme.name}</dt>
            <dd className="three-goals-texts">
              <span className="three-goals-year">今年: {year.text}</span>
            </dd>
            {counts && (
              <dd className={`goals-today ${c ? "" : "zero"}`}>
                {c ? `今日やる ${c.total}件${c.done ? `(済み${c.done})` : ""}` : "今日やる なし"}
              </dd>
            )}
          </div>
        );
      })}
    </dl>
  );
}

/** AI画面のカードを開いているかを、端末に覚える鍵(fold の時だけ使う) */
const FOLD_KEY = "todo:three:ai-open";

/**
 * 目標のカード。
 * - ホーム(plans と date を渡す): 計画の節目を3つまで上に出し、残りの計画は1行にたたむ。スマホでは、全体を1行にたたむ(#1597)
 * - AI画面(fold): 今週の節目と今年の目標を、文だけで出す。開け閉めは端末に覚える。
 *   高いと、下の AI の列が画面の外へ押し出される(#750・e2e ph427)。日を直す案は、ホームで答える
 */
export default function GoalsCard({ fold = false, plans, date }: { fold?: boolean; plans?: RunningPlan[]; date?: string }) {
  const { data: d } = useThree();
  const { data: w, failed, hold } = useWeekView();
  const today = useToday(!fold);
  const [open, setOpen] = useState(true);
  useEffect(() => {
    if (!fold) return;
    const saved = read(FOLD_KEY);
    setOpen(saved !== null ? saved === "1" : !window.matchMedia(PHONE_MQ).matches);
  }, [fold]);
  const homeFold = useHomeFold("goals");
  const home = !fold && plans !== undefined && date !== undefined;
  // 節目を読めない時も、走っている計画は出す(前の欄の形)
  if (!w) return failed && home ? <PlansStrip plans={plans!} today={date!} /> : null;
  const all = [...w.top, ...w.moving, ...w.still];
  const live = [...w.top, ...w.moving];
  const hasYear = !!d?.yearGoals.length;
  if (!all.length && !hasYear && !w.loose.length) return null;
  // たたんでいる間と AI画面では、答えを待つ案の数を札で出す。押すと、その計画の窓が開く
  const asks = asksOf(all);
  const asksChip = asks.length > 0 && (
    <button type="button" className="home-fold-plans mile-asks" onClick={() => openMiles(asks[0].key)}>
      答える案 {asks.length}つ
    </button>
  );
  if (home && homeFold.folded) {
    const planN = planCountLabel(all.length);
    return (
      <section className="today-three goals-card folded home-folded" aria-label="目標">
        <div className="three-head">
          <h2 className="three-heading">目標</h2>
          <span className="three-yesterday">{weekSummary(live)}</span>
          {asksChip || (planN && <span className="home-fold-plans">{planN}</span>)}
          <button type="button" className="link-btn three-fold" aria-expanded={false} onClick={homeFold.toggle}>
            開く
          </button>
        </div>
      </section>
    );
  }
  if (fold) {
    const toggle = () =>
      setOpen((v) => {
        write(FOLD_KEY, v ? "0" : "1");
        return !v;
      });
    return (
      <section className={`today-three goals-card ${open ? "" : "folded"}`} aria-label="目標">
        <div className="three-head">
          <h2 className="three-heading">目標</h2>
          <span className="three-yesterday">{weekSummary(live)}</span>
          {asksChip}
          <button type="button" className="link-btn three-fold" aria-expanded={open} onClick={toggle}>
            {open ? "たたむ" : "開く"}
          </button>
        </div>
        {open && d && <YearRows d={d} />}
      </section>
    );
  }
  return (
    <section className="today-three goals-card strong" aria-label="目標">
      <div className="goals-head">
        <h2 className="goals-title">今週の目標</h2>
        <span className="goals-range">
          {md(w.weekStart)}〜{md(w.weekEnd)} ・ 計画から自動で出ています
        </span>
        {all.some((p) => p.schedule) && (
          <button type="button" className="link-btn goals-schedule" onClick={() => openMiles()}>
            計画の日程
          </button>
        )}
        {/* AIのおすすめの「たたむ」と取り違えないよう、文を分ける */}
        {homeFold.can && (
          <button type="button" className="link-btn three-fold home-fold-btn" aria-expanded={true} onClick={homeFold.toggle}>
            1行にする
          </button>
        )}
      </div>
      <WeekPlans d={w} plans={plans ?? []} today={date ?? w.weekStart} hold={hold} />
      {d && <YearRows d={d} today={today.tasks} />}
    </section>
  );
}

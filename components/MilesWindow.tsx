"use client";

import React, { useCallback, useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { OverWindow } from "./MapWindow";
import { REFRESH_EVENT } from "./QuickAdd";
import { OPEN_MILES_EVENT, showToast } from "./taskActions";
import { AskBox, MileBar, MILES_TOAST, sendMiles, undoMiles, WhyBox } from "./WeekMiles";
import { daysBetween, md, mdFrom, MILE_NO, monthTicks, segOf, shiftDay } from "@/lib/milestoneRules";
import type { MileView, PlanMiles } from "@/lib/milestones";
import { dayOf } from "@/lib/todayThree";

/**
 * 計画の日程と、節目を決める窓(#1776)。
 * - 節目を決める: 担当の AI が書いた案に、「この節目でよい」か「違う」を押す。計画ごとに1回だけ聞く
 * - 計画の日程: 節目を横の棒で並べ、はじめに決めた日と今日を重ねる。日が動いた事が、前は画面のどこにも出なかった
 */
type PlanRef = { key: string; name: string; on: boolean; draft: boolean };

/** 節目の案(1回だけ聞く) */
function DraftCard({ plan, onDone }: { plan: PlanMiles; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [no, setNo] = useState<number | null>(null);
  const answer = async (ok: boolean) => {
    if (busy) return;
    setBusy(true);
    const r = await sendMiles<{ answer: number }>({ draft: { plan: plan.key, ok } });
    setBusy(false);
    if (!r) return onDone();
    if (!ok) return setNo(r.answer);
    showToast({ id: MILES_TOAST, text: "この節目に決まりました。今週の目標に出ます", action: { label: "元に戻す", run: () => void undoMiles(r.answer) } });
    onDone();
  };
  return (
    <section className="miles-card" aria-label="節目の案">
      <h3 className="miles-head">節目を決める</h3>
      <p className="miles-plan">{plan.name}</p>
      <p className="mile-meta">担当の AI が書いた案です。計画を作る時に、1回だけ聞きます</p>
      <ol className="miles-list">
        {plan.draft.map((m) => (
          <li key={m.id} className="miles-row">
            <p className="miles-text">
              {MILE_NO[m.no]} {m.text}
            </p>
            <p className="mile-meta">
              {md(m.due)} まで ・ タスク{m.total}件{m.done > 0 ? `(${m.done}件は済み)` : ""}
              {m.fixed && " ・ 外との約束の日"}
            </p>
            {m.left.length > 0 && <p className="mile-note">残り: {m.left.join("・")}</p>}
          </li>
        ))}
      </ol>
      {no === null ? (
        <div className="mile-acts">
          <button type="button" className="btn primary" disabled={busy} onClick={() => void answer(true)}>
            この節目でよい
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => void answer(false)}>
            違う
          </button>
        </div>
      ) : (
        <>
          <p className="mile-done">担当の AI が書き直して、もう一度出します</p>
          <WhyBox answer={no} label="どこが違うか、一言" onClose={onDone} />
        </>
      )}
    </section>
  );
}

function Track({ m, seg, pct, today }: { m: MileView; seg: { from: string; to: string }; pct: (d: string) => number; today: string }) {
  const left = pct(seg.from);
  return (
    <div className="mile-track" aria-hidden="true">
      <span className="mile-track-line" />
      <span className={`mile-seg ${m.finished ? "done" : ""}`} style={{ left: `${left}%`, width: `max(8px, ${pct(seg.to) - left}%)` }} />
      {!m.finished && m.firstDue !== m.due && <span className="mile-was" style={{ left: `${pct(m.firstDue)}%` }} />}
      <span className="mile-now" style={{ left: `${pct(today)}%` }} />
    </div>
  );
}

function Schedule({ plan, today }: { plan: PlanMiles; today: string }) {
  const miles = plan.miles;
  const days = [today, ...miles.flatMap((m) => [m.due, m.firstDue, ...(m.doneOn ? [m.doneOn] : [])])].sort();
  const start = plan.start && plan.start < days[0] ? plan.start : days[0];
  const end = days.at(-1)! > start ? days.at(-1)! : shiftDay(start, 1);
  const span = daysBetween(start, end);
  const pct = (d: string) => Math.min(100, Math.max(0, (daysBetween(start, d) / span) * 100));
  return (
    <section className="miles-card" aria-label="計画の日程">
      <p className="miles-plan">{plan.name}</p>
      <p className="mile-meta">
        {md(start)} 〜 {mdFrom(miles.at(-1)!.due, today)}
      </p>
      <div className="mile-scale" aria-hidden="true">
        {monthTicks(start, end).map((t) => (
          <span key={t} style={{ left: `${pct(t)}%`, transform: t === start ? "none" : pct(t) > 92 ? "translateX(-100%)" : "translateX(-50%)" }}>
            {md(t)}
          </span>
        ))}
      </div>
      <ol className="miles-list">
        {miles.map((m, i) => (
          <li key={m.id} className="miles-row">
            <p className="miles-text">
              {MILE_NO[m.no]} {m.text}
            </p>
            <Track m={m} seg={segOf(miles, i, start)} pct={pct} today={today} />
            <p className="mile-meta">
              {m.finished ? `済み ${m.doneOn ? mdFrom(m.doneOn, today) : ""}` : `${mdFrom(m.due, today)} まで`} ・ タスク{m.total}件のうち{m.done}件
              {m.fixed && " ・ 外との約束の日(アプリは動かしません)"}
            </p>
            {!m.finished && m.firstDue !== m.due && (
              <p className="mile-moved">
                はじめは {mdFrom(m.firstDue, today)}。{m.movedAt ? `${md(new Date(m.movedAt).toLocaleDateString("sv-SE"))} に動かしました` : ""}
              </p>
            )}
          </li>
        ))}
      </ol>
      <p className="mile-key" aria-hidden="true">
        <span>
          <i className="done" />
          済み
        </span>
        <span>
          <i />
          これから
        </span>
        <span>
          <i className="was" />
          はじめに決めた日
        </span>
        <span>
          <i className="now" />
          今日
        </span>
      </p>
    </section>
  );
}

function MilesWindow({ first, onClose }: { first: string; onClose: () => void }) {
  const [key, setKey] = useState(first);
  const [data, setData] = useState<{ plan: PlanMiles | null; list: PlanRef[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/milestones?plan=${encodeURIComponent(key)}`);
      const j = (await r.json()) as { plan?: PlanMiles; list?: PlanRef[]; error?: string };
      setData({ plan: j.plan ?? null, list: j.list ?? [] });
      setError(r.ok ? null : (j.error ?? "読めませんでした"));
    } catch {
      setError("つながらないため、読めませんでした");
    }
  }, [key]);
  useEffect(() => {
    void load();
    window.addEventListener(REFRESH_EVENT, load);
    return () => window.removeEventListener(REFRESH_EVENT, load);
  }, [load]);
  const done = () => void window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
  const plan = data?.plan ?? null;
  const today = dayOf(new Date()).date;
  return (
    <OverWindow label="計画の日程" onClose={onClose}>
      <div className="miles-body">
        {data && data.list.length > 1 && (
          <div className="miles-pick" role="group" aria-label="計画を選ぶ">
            {data.list.map((p) => (
              <button key={p.key} type="button" className="chip-btn" aria-pressed={plan?.key === p.key} onClick={() => setKey(p.key)}>
                {p.name}
                {p.draft && <span className="miles-pick-draft">案</span>}
              </button>
            ))}
          </div>
        )}
        {error && <p className="mile-meta">{error}</p>}
        {!data && !error && <p className="mile-meta">読み込み中…</p>}
        {plan && plan.draft.length > 0 && <DraftCard key={plan.draft[0].id} plan={plan} onDone={done} />}
        {plan?.ask && <AskBox key={`${plan.ask.mileId}-${plan.ask.kind}`} plan={plan.key} ask={plan.ask} today={today} />}
        {plan && plan.miles.length > 0 && <Schedule plan={plan} today={today} />}
        {plan && !plan.miles.length && !plan.draft.length && <p className="mile-meta">この計画の節目は、まだありません。担当の AI が案を書くと、ここに出ます</p>}
      </div>
    </OverWindow>
  );
}

/** openMiles() を受けて窓を開く。窓の中のリンクで別のページへ移ったら閉じる */
export default function MilesWindowHost() {
  const pathname = usePathname();
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    const on = (e: Event) => setOpen((e as CustomEvent<{ key?: string }>).detail?.key ?? "");
    window.addEventListener(OPEN_MILES_EVENT, on);
    return () => window.removeEventListener(OPEN_MILES_EVENT, on);
  }, []);
  useEffect(() => setOpen(null), [pathname]);
  return open === null ? null : <MilesWindow key={open} first={open} onClose={() => setOpen(null)} />;
}

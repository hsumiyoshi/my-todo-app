"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { REFRESH_EVENT } from "./QuickAdd";
import { fetchWithTimeout, jaError, openMiles, openTask, showToast } from "./taskActions";
import { usePolling } from "./usePolling";
import { nowStep, turnOf } from "./planCard";
import { PlanCur, PlanSteps, stepTitle, type RunningPlan } from "./PlansStrip";
import { askTexts, md, MILE_NO, smallLine, type MileAsk, type WeekPlan } from "@/lib/milestoneRules";
import type { LooseTask, WeekView } from "@/lib/milestones";

/**
 * ホームの「今週の目標」の中身(#1776)。計画の節目のうち、今週に当たる物をアプリが出す。
 * 前は、毎週テーマごとに候補から選ぶか、自分で書いていた。候補は計画の次の段の題名で、目標の文になっていなかった。
 * 決まり(並び・日の計算・文)は lib/milestoneRules.ts、読み書きは lib/milestones.ts
 */

/** 今週の目標を読む。hold(true) の間は読み直さない(「違う」の訳を書いている間に、案の欄が消えないように) */
export function useWeekView(active = true) {
  const [data, setData] = useState<WeekView | null>(null);
  const [failed, setFailed] = useState(false);
  const held = useRef(false);
  const load = useCallback(async () => {
    if (!active || held.current) return;
    try {
      const r = await fetch("/api/milestones");
      if (r.ok && !held.current) setData((await r.json()) as WeekView);
      setFailed(!r.ok);
    } catch {
      // つながらない時は、前に読んだ物のまま
      setFailed(true);
    }
  }, [active]);
  useEffect(() => {
    void load();
    window.addEventListener(REFRESH_EVENT, load);
    return () => window.removeEventListener(REFRESH_EVENT, load);
  }, [load]);
  usePolling(load, 60_000);
  const hold = useCallback((on: boolean) => void (held.current = on), []);
  return { data, failed, hold };
}

/** 「元に戻す」のトーストの札。1つだけ出す(元に戻せるのは、いちばん新しい答えだけ) */
export const MILES_TOAST = "miles";

const reloadAll = () => void window.dispatchEvent(new CustomEvent(REFRESH_EVENT));

/** 節目の口へ送る。だめだった時は、訳をトーストで出して null を返す */
export async function sendMiles<T>(body: unknown): Promise<T | null> {
  try {
    const r = await fetchWithTimeout("/api/milestones", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = (await r.json().catch(() => null)) as (T & { error?: string }) | null;
    if (r.ok) return j;
    showToast({ text: `できませんでした: ${jaError(j?.error ?? String(r.status))}`, tone: "error" });
  } catch {
    showToast({ text: "つながらないため送れませんでした。電波の良い所でもう一度押してください", tone: "error" });
  }
  return null;
}
/** 答えを元に戻す(押し間違い)。人間か AI がその後に動かした段は、そのまま残る */
export async function undoMiles(answer: number) {
  const r = await sendMiles<{ kept: number }>({ undo: { answer } });
  if (!r) return;
  showToast({ id: MILES_TOAST, text: r.kept ? `元に戻しました。その後に動かしたタスク${r.kept}件は、そのままです` : "元に戻しました" });
  reloadAll();
}

/** 「違う」の後の、訳を一言書く欄。書かなくてもよい */
export function WhyBox({ answer, label, onClose }: { answer: number; label: string; onClose: () => void }) {
  const [text, setText] = useState("");
  const send = async () => {
    if (!text.trim()) return onClose();
    if (await sendMiles({ note: { answer, text } })) {
      showToast({ text: "訳を残しました。担当の AI が、案を作り直します" });
      onClose();
    }
  };
  return (
    <form
      className="mile-why"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <input type="text" value={text} maxLength={200} placeholder={`${label}(書かなくてもよい)`} aria-label={label} onChange={(e) => setText(e.target.value)} />
      <button type="submit" className="btn small">
        {text.trim() ? "送る" : "閉じる"}
      </button>
    </form>
  );
}

/** 段の数だけ区切った棒。済んだ段を塗る */
export function MileBar({ total, done }: { total: number; done: number }) {
  return (
    <span className="mile-bar" role="img" aria-label={`タスク${total}件のうち${done}件が済み`}>
      {Array.from({ length: total }, (_, i) => (
        <i key={i} className={i < done ? "done" : ""} />
      ))}
    </span>
  );
}

/** 日を直す案。「よい」か「違う」を押すだけにする */
export function AskBox({ plan, ask, today, hold }: { plan: string; ask: MileAsk; today: string; hold?: (on: boolean) => void }) {
  const [busy, setBusy] = useState(false);
  const [no, setNo] = useState<number | null>(null);
  const t = askTexts(ask, today);
  const answer = async (ok: boolean) => {
    if (busy) return;
    setBusy(true);
    const r = await sendMiles<{ answer: number; moved: number }>({ ask: { plan, mile: ask.mileId, ok, to: ask.moves[0]?.to ?? null } });
    setBusy(false);
    if (!r) return reloadAll();
    if (ok) {
      showToast({ id: MILES_TOAST, text: ask.moves.length ? "節目とタスクの日を動かしました" : "タスクの日を置き直しました", action: { label: "元に戻す", run: () => void undoMiles(r.answer) } });
      reloadAll();
      return;
    }
    hold?.(true);
    setNo(r.answer);
  };
  if (no !== null)
    return (
      <div className="mile-ask">
        <p className="mile-done">日はそのままにしました</p>
        <WhyBox
          answer={no}
          label="違う訳を一言"
          onClose={() => {
            hold?.(false);
            reloadAll();
          }}
        />
      </div>
    );
  return (
    <div className="mile-ask" role="group" aria-label="日を直す案">
      <p className="mile-late">{t.late}</p>
      {t.question && <p className="mile-q">{t.question}</p>}
      {t.note && <p className="mile-note">{t.note}</p>}
      {t.question && (
        <div className="mile-acts">
          <button type="button" className="btn primary" disabled={busy} onClick={() => void answer(true)}>
            {t.yes}
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => void answer(false)}>
            違う
          </button>
        </div>
      )}
    </div>
  );
}

/** 仮に出す段の数(残りは「ほか3つ」) */
const STEPS_SHOWN = 2;

/** 計画の、今週の中身。節目があれば節目、無ければ今週の段、残りが少なければ計画の終わり */
function Goal({ w }: { w: WeekPlan }) {
  const [all, setAll] = useState(false);
  if (w.kind === "mile" && w.mile) {
    const m = w.mile;
    return (
      <>
        <p className="mile-goal">
          {MILE_NO[m.no]} {m.text}
        </p>
        <p className="mile-meta">
          {md(m.due)} まで ・ タスク{m.total}件のうち{m.done}件が済み
          {w.week !== "hit" && "。今週に当たる節目はありません"}
        </p>
        <MileBar total={m.total} done={m.done} />
        <p className="mile-meta">
          {w.after.length > 0 && <>その次: {w.after.map((a) => `${MILE_NO[a.no]} ${md(a.due)}`).join(" ・ ")} </>}
          <button type="button" className="link-btn mile-open" onClick={() => openMiles(w.key)}>
            日程を見る
          </button>
        </p>
      </>
    );
  }
  if (w.kind === "end" && w.end)
    return (
      <>
        <p className="mile-goal">{w.end.text}</p>
        <p className="mile-meta">
          {w.end.due ? `${md(w.end.due)} まで ・ ` : ""}残りのタスク{w.end.left}件
        </p>
      </>
    );
  const shown = all ? w.steps : w.steps.slice(0, STEPS_SHOWN);
  return (
    <>
      <p className="mile-goal">{w.steps.length ? `今週のタスク${w.steps.length}件` : "今週の日付が付いたタスクは、ありません"}</p>
      <p className="mile-meta">{w.steps.length ? "節目がまだ無いので、タスクの予定日から仮に出しています" : "節目もまだありません"}</p>
      {w.steps.length > 0 && (
        <ul className="mile-steps">
          {shown.map((s) => (
            <li key={s.id}>
              <button type="button" className="link-btn mile-step" onClick={() => openTask(s.id)}>
                {s.title}
              </button>
              ({md(s.date)})
            </li>
          ))}
          {w.steps.length > STEPS_SHOWN && (
            <li className="mile-more">
              <button type="button" className="link-btn" aria-expanded={all} onClick={() => setAll((v) => !v)}>
                {all ? "たたむ" : `ほか${w.steps.length - STEPS_SHOWN}つ`}
              </button>
            </li>
          )}
        </ul>
      )}
    </>
  );
}

function DraftButton({ k }: { k: string }) {
  return (
    <button type="button" className="btn small mile-draft" onClick={() => openMiles(k)}>
      節目の案を見る
    </button>
  );
}

/** 計画の名前。押すと、今の1件と段の一覧が開く(#1524 の計画のカードと同じ中身) */
function PlanName({ w, plan, open, onToggle }: { w: WeekPlan; plan?: RunningPlan; open: boolean; onToggle: () => void }) {
  // 名前を付けた計画は、段の題名での呼び方を説明に添える(#1501)
  const orig = plan?.name ? `(タスクの題名では ${plan.kind === "label" ? `【${plan.title}】` : plan.title})` : "";
  return plan ? (
    <button type="button" className="mile-plan-name" aria-expanded={open} title={`タスクの一覧を開く${orig}`} onClick={onToggle}>
      <span aria-hidden="true">{open ? "▾" : "▸"}</span> {w.name}
    </button>
  ) : (
    <span className="mile-plan-name">{w.name}</span>
  );
}
function PlanInside({ plan, today }: { plan: RunningPlan; today: string }) {
  return (
    <div className="mile-inside">
      <PlanCur plan={plan} today={today} />
      <PlanSteps p={plan} today={today} />
    </div>
  );
}

/** 上に出す計画1つ */
function TopPlan({ w, plan, today, hold }: { w: WeekPlan; plan?: RunningPlan; today: string; hold: (on: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const now = plan && w.yours ? nowStep(plan)?.step : null;
  const turn = plan && now ? turnOf(plan, now) : null;
  return (
    <li className="mile-plan" data-plan={w.key}>
      <PlanName w={w} plan={plan} open={open} onToggle={() => setOpen((v) => !v)} />
      <Goal w={w} />
      {/* 段の一覧を開いている間は、同じ物がすぐ下に出る */}
      {!open && plan && now && turn?.tone === "you" && (
        <p className="mile-yours">
          <span className="plan-turn you">{turn.text}</span>{" "}
          <button type="button" className="link-btn mile-step" onClick={() => openTask(now.id)}>
            {stepTitle(plan, now)}
          </button>
        </p>
      )}
      {w.draft && <DraftButton k={w.key} />}
      {w.ask && <AskBox key={`${w.ask.mileId}-${w.ask.kind}`} plan={w.key} ask={w.ask} today={today} hold={hold} />}
      {open && plan && <PlanInside plan={plan} today={today} />}
    </li>
  );
}

/** 押すと開く1行(ほかに今週動く計画・今週は動かない計画・計画に入っていない物) */
function Fold({ label, act = "見る", children }: { label: string; act?: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="mile-fold" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span>{label}</span>
        <span className="mile-fold-act">{open ? "たたむ" : act}</span>
      </button>
      {open && children}
    </>
  );
}

function SmallPlan({ w, plan, today }: { w: WeekPlan; plan?: RunningPlan; today: string }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="mile-small" data-plan={w.key}>
      <PlanName w={w} plan={plan} open={open} onToggle={() => setOpen((v) => !v)} />
      <span className="mile-small-line">{smallLine(w)}</span>
      {w.draft && <DraftButton k={w.key} />}
      {open && plan && <PlanInside plan={plan} today={today} />}
    </li>
  );
}

function Loose({ list }: { list: LooseTask[] }) {
  return (
    <ul className="mile-loose">
      {list.map((t) => (
        <li key={t.id}>
          <button type="button" className="link-btn mile-step" onClick={() => openTask(t.id)}>
            {t.title}
          </button>{" "}
          <span className="mile-small-line">
            {md(t.date)}
            {t.ai ? " ・ AI" : ""}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** 今週の目標のカードの中身。plans(/api/plans)は、段の一覧を開くのに使う */
export function WeekPlans({ d, plans, today, hold }: { d: WeekView; plans: RunningPlan[]; today: string; hold: (on: boolean) => void }) {
  const planOf = new Map(plans.map((p) => [p.key, p]));
  const yours = d.loose.filter((t) => !t.ai).length;
  const small = (list: WeekPlan[]) => (
    <ul className="mile-smalls">
      {list.map((w) => (
        <SmallPlan key={w.key} w={w} plan={planOf.get(w.key)} today={today} />
      ))}
    </ul>
  );
  return (
    <div className="mile-week">
      {d.top.length > 0 ? (
        <ul className="mile-plans">
          {d.top.map((w) => (
            <TopPlan key={w.key} w={w} plan={planOf.get(w.key)} today={today} hold={hold} />
          ))}
        </ul>
      ) : (
        <p className="mile-meta mile-none">今週に動く計画はありません</p>
      )}
      {d.moving.length > 0 && <Fold label={`ほかに今週動く計画 ${d.moving.length}つ`}>{small(d.moving)}</Fold>}
      {d.still.length > 0 && <Fold label={`今週は動かない計画 ${d.still.length}つ`}>{small(d.still)}</Fold>}
      {d.loose.length > 0 && (
        <Fold label={`計画に入っていない今週の物: あなた${yours}件・AI ${d.loose.length - yours}件`} act="一覧">
          <Loose list={d.loose} />
        </Fold>
      )}
    </div>
  );
}

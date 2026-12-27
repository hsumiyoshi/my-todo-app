"use client";

import { useCallback, useEffect, useState } from "react";
import { REFRESH_EVENT } from "./QuickAdd";
import { openTask, showToast } from "./taskActions";
import { usePolling } from "./usePolling";
import { PHONE_MQ } from "./phone";
import { useHomeFold } from "./useHomeFold";
import { goalsSummary, planCountLabel } from "@/lib/homeFold";
import { dayOf, type Goal } from "@/lib/todayThree";
import { themeCounts } from "@/lib/todayMarkRules";
import { useToday } from "./todayData";
import type { ApiTask } from "./types";
import PlansStrip, { PlanRow, type RunningPlan } from "./PlansStrip";
import Link from "next/link";
import type { GoalCandidate, ThreeOverview } from "@/lib/three/overview";

/**
 * 今週と今年の目標のカード(#730 のうち、目標の部分)。ホームとAI画面の上に出す。
 * 週の始め(日曜。夜も出す)から「決めた」を押すまで、テーマごとに今週の目標の候補を上に出す。週は日曜〜土曜(#1164)。
 * 「決めた」「あとで」はデータベースに残し、どの端末で押しても全部の端末で閉じる(#1496)。
 * 今日の3つと夜の「今日をしめる」は、#1477 でやめた。人間は「今日の三つと締めは使わなくなってきたので廃止でいい」と書き、
 * 一覧で「今日やる」の旗を付ける形を選んだ(components/TodayMark.tsx)。目標は残すと決めた(質問648)。
 * サーバーの口(/api/three の決める・しめる)と、これまでの記録(day_plans)は消さずに残した
 */

const WEEK_DONE_KEY = (week: string) => `todo:three:week:${week}`;
const LATER_KEY = (date: string) => `todo:three:later:${date}`;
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

export function useThree(active = true) {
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

/**
 * 候補や決めた目標の元のタスクを、タスクの窓で開く(#1169)。人間は「タスク名からだと思い出せない場合があるので、
 * タスクモーダルを開けるようにしてほしい」と書いた。候補の札を押すと目標に決まるので、開く印は札の横に分けて置く
 */
function Peek({ id, text }: { id: string; text: string }) {
  return (
    <button type="button" className="link-btn three-week-peek" aria-label={`${text}の中身を見る`} onClick={() => openTask(id)}>
      中身
    </button>
  );
}

/** 週の始め(日曜。夜も)から「決めた」まで: テーマごとに今週の目標を1つ押す(先週の今日の3つの数は、#1477 で外した) */
function WeekGoals({ d, reload, onHide }: { d: ThreeOverview; reload: () => void; onHide: (scope: "week" | "today") => void }) {
  const wp = d.weekPrompt!;
  const [writing, setWriting] = useState<Record<string, string>>({});
  const save = async (category: string, c: { text: string; taskId?: string | null; plan?: string | null }) => {
    const r = await fetch("/api/three/goals", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "week", period: d.weekStart, category, text: c.text, taskId: c.taskId ?? null, plan: c.plan ?? null }),
    });
    if (!r.ok) {
      showToast({ text: ((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? "残せませんでした", tone: "error" });
      return;
    }
    setWriting((cur) => ({ ...cur, [category]: "" }));
    reload();
  };
  return (
    <section className="three-week" aria-label="今週の目標を選ぶ">
      <div className="three-week-head">
        <strong>今週の目標を選ぶ</strong>
        <span className="three-week-last">週は日曜〜土曜。日曜は夜も選べます</span>
      </div>
      {d.themes.map((t) => {
        const current = d.weekGoals.find((g) => g.category === t.id);
        const cands: GoalCandidate[] = wp.candidates[t.id] ?? [];
        const yg = d.yearGoals.find((g) => g.category === t.id);
        return (
          <div key={t.id} className="three-week-theme">
            <span className="three-week-name">{t.name}</span>
            {yg && <span className="three-week-year">今年: {yg.text}</span>}
            {current && (
              <span className="three-week-set">
                今週: {current.text}
                {current.taskId && <Peek id={current.taskId} text={current.text} />}
                <button type="button" className="link-btn" onClick={() => void save(t.id, { text: "" })}>
                  外す
                </button>
              </span>
            )}
            {!current && (
              <span className="three-week-cands">
                {cands.map((c) => (
                  <span key={`${c.from}-${c.text}`} className="three-week-cand">
                    <button type="button" className="chip-btn" onClick={() => void save(t.id, c)}>
                      {c.text}
                    </button>
                    {c.taskId && <Peek id={c.taskId} text={c.text} />}
                  </span>
                ))}
                <input
                  type="text"
                  className="three-week-input"
                  placeholder="書いて Enter"
                  aria-label={`${t.name}の今週の目標を書く`}
                  maxLength={100}
                  value={writing[t.id] ?? ""}
                  onChange={(e) => setWriting((cur) => ({ ...cur, [t.id]: e.target.value }))}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing && (writing[t.id] ?? "").trim()) void save(t.id, { text: writing[t.id] });
                  }}
                />
              </span>
            )}
          </div>
        );
      })}
      <div className="three-foot">
        <button type="button" className="btn small primary" onClick={() => onHide("week")}>
          決めた
        </button>
        <button type="button" className="link-btn" onClick={() => onHide("today")}>
          あとで
        </button>
      </div>
    </section>
  );
}

/**
 * 今年と今週の目標を、テーマごとに並べる(#1171)。「決めた」の後も、ホームとAI画面の上に残す。
 * 人間は「今年の目標・今週の目標は、決めた後もホライズンとか普段使うページで見えるようにしておいてほしい」と書き、
 * 「今日の3つの下に今年と今週を並べ、ほかの画面の上の1行にも今週を出す」を選んだ(質問575)
 */
/** テーマごとに出す計画の数(#1483 の D)。残りは「ほか n件」でその場に開く */
const PLANS_PER_THEME = 2;

/** テーマの行の下の計画(#1483 の D)。いまの「走っている計画」の欄と同じ行(PlanRow)を出す */
function ThemePlans({ plans, today }: { plans: RunningPlan[]; today: string }) {
  const [all, setAll] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  if (!plans.length) return null;
  const shown = all ? plans : plans.slice(0, PLANS_PER_THEME);
  return (
    <ul className="plans-list goals-plans">
      {shown.map((p) => {
        const isOpen = expanded === p.key;
        return <PlanRow key={p.key} p={p} today={today} isOpen={isOpen} onToggle={() => setExpanded(isOpen ? null : p.key)} />;
      })}
      {plans.length > PLANS_PER_THEME && (
        <li className="plan-row plan-more">
          <button type="button" className="link-btn" aria-expanded={all} onClick={() => setAll((v) => !v)}>
            {all ? "たたむ" : `ほかの計画 ${plans.length - PLANS_PER_THEME}件`}
          </button>
        </li>
      )}
    </ul>
  );
}

function GoalsLine({
  d,
  today,
  plans,
  date,
}: {
  d: ThreeOverview;
  today?: ApiTask[] | null;
  /** ホームだけ: 走っている計画(テーマ付き)。テーマの行の下に入れる(#1483 の D) */
  plans?: RunningPlan[];
  /** 計画の締切の色分けに使う、今日の日付 */
  date?: string;
}) {
  const known = new Set(d.themes.map((t) => t.id));
  const plansOf = (id: string) => (plans ?? []).filter((p) => p.theme === id);
  const rows = d.themes
    .map((t) => ({
      theme: t,
      year: d.yearGoals.find((g) => g.category === t.id),
      week: d.weekGoals.find((g: Goal) => g.category === t.id),
      plans: plansOf(t.id),
    }))
    .filter((r) => r.year || r.week || r.plans.length);
  // どのテーマにも入らない計画は、一番下にまとめる
  const loose = (plans ?? []).filter((p) => !p.theme || !known.has(p.theme));
  if (!rows.length && !loose.length) return null;
  // ホームでは、テーマごとの今日やるの数を添える(#1483)。読み込む前(null)は出さない
  const counts = today ? themeCounts(today) : null;
  return (
    <dl className="three-goals" aria-label="今年と今週の目標">
      {rows.map(({ theme, year, week, plans: tp }) => {
        const c = counts?.[theme.id];
        return (
          <div key={theme.id} className="three-goals-row" data-theme={theme.id}>
            <dt className="three-goals-theme">{theme.name}</dt>
            <dd className="three-goals-texts">
              <span className={`three-goals-week ${week ? "" : "unset"}`}>
                {counts ? "" : "今週: "}
                {week ? week.text : "まだ選んでいません"}
              </span>
              {year && <span className="three-goals-year">今年: {year.text}</span>}
            </dd>
            {/* テーマ全体の今日やるの数(#1524)。前の「今日 4件」「今日やるに無し」は、どの段の話か分かりにくかった */}
            {counts && (
              <dd className={`goals-today ${c ? "" : "zero"}`}>
                {c ? `今日やる ${c.total}件${c.done ? `(済み${c.done})` : ""}` : "今日やる なし"}
              </dd>
            )}
            {plans && date && tp.length > 0 && (
              <dd className="goals-plans-cell">
                <ThemePlans plans={tp} today={date} />
              </dd>
            )}
          </div>
        );
      })}
      {plans && date && loose.length > 0 && (
        <div className="three-goals-row loose" data-theme="">
          <dt className="three-goals-theme">テーマなし</dt>
          <dd className="goals-plans-cell">
            <ThemePlans plans={loose} today={date} />
          </dd>
        </div>
      )}
    </dl>
  );
}

/** 週の範囲の見出し(日曜〜土曜。#1164)。「12/14〜12/20」 */
function weekRange(start: string): string {
  const md = (d: Date) => `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
  const s = new Date(`${start}T00:00:00Z`);
  return `${md(s)}〜${md(new Date(s.getTime() + 6 * 86_400_000))}`;
}

/**
 * 「今週の目標を選ぶ」の欄を閉じた印を、データベースに残す(#1496)。week は「決めた」(その週)、today は「あとで」(その日)。
 * 前は押した端末にだけ残し、押していない端末では選ぶ欄が出続けて、スマホと Web で見え方が食い違った。送れたら true
 */
async function hidePrompt(scope: "week" | "today", date: string): Promise<boolean> {
  try {
    const r = await fetch("/api/three/prompt", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ scope, date }) });
    return r.ok;
  } catch {
    return false;
  }
}

/** AI画面のカードを開いているかを、端末に覚える鍵(fold の時だけ使う) */
const FOLD_KEY = "todo:three:ai-open";


/**
 * 目標のカード。fold: AI画面で使う。スマホでは1行にたたんでおき、押すと開く(頼む欄を画面の下へ押し出さないように。
 * e2e ph427 が見つけた)。広い画面では開いておく。開け閉めは端末に覚える。
 * 目標も候補も無い時は出さない
 */
export default function GoalsCard({ fold = false, plans, date }: { fold?: boolean; plans?: RunningPlan[]; date?: string }) {
  const { data: d, failed, reload } = useThree();
  // ホーム(fold でない)では、見出しと太い枠で目立たせ、分野ごとの今日やるの数を添える(#1483 の A)。
  // 人間は「今週の目標に存在感が無い」と書き、見本から A を選んだ(質問652)
  const today = useToday(!fold);
  const [open, setOpen] = useState(true);
  // AI画面(fold)では、今週の目標を選ぶ欄を1行にしておき、押すとその場で開く。開いたままだと約250pxあり、
  // 高さ680pxほどの画面では、下のAIの列が画面の外へ押し出された(#750)。ホームでは、はじめから開く
  const [weekOpen, setWeekOpen] = useState(!fold);
  useEffect(() => {
    if (!fold) return;
    const saved = read(FOLD_KEY);
    setOpen(saved !== null ? saved === "1" : !window.matchMedia(PHONE_MQ).matches);
  }, [fold]);
  // 端末に覚えた「決めた・あとで」を読むまでは、今週の目標の欄を出さない(一瞬出て消えるのを避ける)
  const [hidden, setHidden] = useState(true);
  // スマホのホライズンでは、1行にたたむ(#1597 の案A。決まりは lib/homeFold.ts)。AI画面(fold)は前からの鍵で開け閉めする
  const homeFold = useHomeFold("goals");
  useEffect(() => {
    if (!d) return;
    const weekDone = read(WEEK_DONE_KEY(d.weekStart)) === "done";
    const later = read(LATER_KEY(d.date)) === "1";
    setHidden(weekDone || later);
    // 前にこの端末にだけ残した印(#1496 より前)。サーバーがまだ選ぶ欄を出すなら、印を送って、ほかの端末でも閉じる
    if ((weekDone || later) && d.weekPrompt) {
      void hidePrompt(weekDone ? "week" : "today", d.date).then((ok) => {
        if (ok) void reload();
      });
    }
  }, [d?.weekStart, d?.date]); // eslint-disable-line react-hooks/exhaustive-deps
  // ホームの走っている計画(#1483 の D)。目標を読めない時・週の始めに目標を選んでいる間は、前のとおり別の欄に出す
  const home = !fold && plans !== undefined && date !== undefined;
  const strip = home ? <PlansStrip plans={plans!} today={date!} /> : null;
  if (!d) return failed ? strip : null;
  const showWeek = !!d.weekPrompt && !hidden;
  const hasGoals = d.yearGoals.length > 0 || d.weekGoals.length > 0;
  const hasPlans = home && plans!.length > 0;
  if (!showWeek && !hasGoals && !hasPlans) return null;
  const toggle = () =>
    setOpen((v) => {
      write(FOLD_KEY, v ? "0" : "1");
      return !v;
    });
  const week = d.weekGoals.map((g) => g.text).join(" ・ ");
  // スマホのホライズンで、たたんでいる時は1行だけ出す(週の始めに選ぶ欄も、走っている計画も、開いてから出す)
  if (home && homeFold.folded) {
    const planN = planCountLabel(plans!.length);
    return (
      <section className="today-three goals-card folded home-folded" aria-label="目標">
        <div className="three-head">
          <h2 className="three-heading">目標</h2>
          <span className="three-yesterday">{goalsSummary(d.weekGoals.map((g) => g.text), showWeek)}</span>
          {planN && <span className="home-fold-plans">{planN}</span>}
          <button type="button" className="link-btn three-fold" aria-expanded={false} onClick={homeFold.toggle}>
            開く
          </button>
        </div>
      </section>
    );
  }
  // スマホのホライズンで開いている時は、1行に戻すボタンを出す(AIのおすすめの「たたむ」と取り違えないよう、文を分ける)
  const homeFoldBtn =
    home && homeFold.phone ? (
      <button type="button" className="link-btn three-fold home-fold-btn" aria-expanded={true} onClick={homeFold.toggle}>
        1行にする
      </button>
    ) : null;
  const strong = !fold && !showWeek;
  const card = (
    <section className={`today-three goals-card ${open ? "" : "folded"} ${strong ? "strong" : ""}`} aria-label="目標">
      {strong && (
        <div className="goals-head">
          <h2 className="goals-title">今週の目標</h2>
          <span className="goals-range">{weekRange(d.weekStart)}</span>
          {/* テーマごとに、計画の目的・切り方・計画に入っていないタスクを見る(#736)。前は走っている計画の欄にあった */}
          {home && (
            <Link href="/themes" className="link-btn plans-strip-themes">
              頭の地図で見る
            </Link>
          )}
          {homeFoldBtn}
        </div>
      )}
      {/* 週の始めに目標を選んでいる間(見出しが無い時)も、スマホのホライズンではたためるようにする */}
      {!strong && !fold && homeFoldBtn && (
        <div className="three-head">
          <h2 className="three-heading">目標</h2>
          {homeFoldBtn}
        </div>
      )}
      {fold && (
        <div className="three-head">
          <h2 className="three-heading">目標</h2>
          {!open && <span className="three-yesterday">{showWeek ? "今週の目標を選ぶ" : week ? `今週: ${week}` : "今週はまだ選んでいません"}</span>}
          <button type="button" className="link-btn three-fold" aria-expanded={open} onClick={toggle}>
            {open ? "たたむ" : "開く"}
          </button>
        </div>
      )}
      {open &&
        (!showWeek ? (
          <GoalsLine d={d} today={fold ? undefined : today.tasks} plans={home ? plans : undefined} date={date} />
        ) : weekOpen ? (
          <WeekGoals
            d={d}
            reload={reload}
            onHide={(scope) => {
              write(scope === "week" ? WEEK_DONE_KEY(d.weekStart) : LATER_KEY(d.date), scope === "week" ? "done" : "1");
              setHidden(true);
              // データベースにも残し、ほかの端末でも閉じる(#1496)。送れない時は、この端末の印で閉じ、次に開いた時に送る
              void hidePrompt(scope, d.date).then((ok) => {
                if (ok) void reload();
              });
            }}
          />
        ) : (
          <button type="button" className="three-week-line" aria-expanded={false} onClick={() => setWeekOpen(true)}>
            <strong>今週の目標を選ぶ</strong>
            <span className="three-week-last">テーマごとに1つ押す</span>
            <span className="three-week-open">開く</span>
          </button>
        ))}
    </section>
  );
  // 週の始めに目標を選んでいる間は、計画を前のとおり別の欄に出す(選ぶ欄の下に計画を混ぜない)
  return showWeek && strip ? (
    <>
      {card}
      {strip}
    </>
  ) : (
    card
  );
}

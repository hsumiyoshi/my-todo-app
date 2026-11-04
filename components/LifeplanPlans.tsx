"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { showToast } from "./taskActions";
import { anchorOf, birthYearOf, type LifePerson } from "@/lib/lifeplan/model";
import type { MoneySettings } from "@/lib/lifeplan/money";
import { manLabel } from "@/lib/lifeplan/moneyForm";
import { comparePlans, niceTicks, PLANS_MAX, presets, type PlanResult, type WorkPlan } from "@/lib/lifeplan/plans";
import type { PlanChoice } from "@/lib/lifeplan/planStore";

/**
 * 働き方の案(#496)。案ごとに「何年から何年まで、今の手取りの何%」を入れ、お金の見通しを線と表で並べて比べる。
 * 1年に1回、選んだ案に印を付けて残す。年表に重ねる案も選べる(onRoadmap)。
 * 金額は人間の画面だけが読む(AIの鍵では /api/lifeplan を断る)
 */

/** 線の色。検証済みのグラフ用の色を、今のまま・案1〜4の順に固定で使う(並べ替えても色は案に付いたまま) */
const SERIES = ["var(--viz-series-1)", "var(--viz-series-2)", "var(--viz-series-3)", "var(--viz-series-4)", "var(--viz-series-5)"];

interface DraftPeriod {
  from: string;
  to: string;
  pct: string;
}
interface DraftPlan {
  key: string;
  id: number | null;
  name: string;
  periods: DraftPeriod[];
}

const draftOf = (p: WorkPlan): DraftPlan => ({
  key: `p${p.id}`,
  id: p.id,
  name: p.name,
  periods: p.periods.map((x) => ({ from: String(x.from), to: x.to === null ? "" : String(x.to), pct: String(x.pct) })),
});

/** 書きかけの案を計算に使える形にする。読めない区切りは計算から外す(残す時はサーバーが確かめる) */
function planOf(d: DraftPlan, i: number): WorkPlan {
  const periods = d.periods.flatMap((x) => {
    const from = Number(x.from);
    const to = x.to.trim() === "" ? null : Number(x.to);
    const pct = Number(x.pct);
    if (!Number.isInteger(from) || (to !== null && (!Number.isInteger(to) || to < from)) || !Number.isFinite(pct) || pct < 0) return [];
    return [{ from, to, pct }];
  });
  return { id: d.id ?? -(i + 1), name: d.name.trim() || `案${i + 1}`, periods };
}

const H = 220;
const PAD = { l: 64, r: 12, t: 10, b: 26 };

/** 残高の線を重ねたグラフ。縦線で年を合わせ、その年の各案の残高を読む */
function PlanChart({ results, birth }: { results: PlanResult[]; birth: number | null }) {
  const years = results[0]?.rows.map((r) => r.year) ?? [];
  const [hover, setHover] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  // 描く幅を表示の幅に合わせる(縮めて描くと、スマホで目盛りの文字が読めないほど小さくなる)
  const [W, setW] = useState(640);
  useEffect(() => {
    const el = boxRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(280, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  if (years.length < 2) return null;
  const all = results.flatMap((r) => r.rows.map((x) => x.balance / 10000));
  const ticks = niceTicks(Math.min(...all), Math.max(...all));
  const yMin = ticks[0];
  const yMax = ticks[ticks.length - 1];
  const x = (year: number) => PAD.l + ((year - years[0]) / (years[years.length - 1] - years[0])) * (W - PAD.l - PAD.r);
  const y = (man: number) => PAD.t + (1 - (man - yMin) / (yMax - yMin || 1)) * (H - PAD.t - PAD.b);
  const decades = years.filter((yr) => yr % 10 === 0);
  const yearAt = (clientX: number) => {
    const box = svgRef.current?.getBoundingClientRect();
    if (!box) return null;
    const vx = ((clientX - box.left) / box.width) * W;
    const t = (vx - PAD.l) / (W - PAD.l - PAD.r);
    return Math.max(years[0], Math.min(years[years.length - 1], Math.round(years[0] + t * (years[years.length - 1] - years[0]))));
  };
  const hy = hover === null ? null : hover;
  // 読み取りの札は、端で枠の外へはみ出さないよう、横の位置を内側に寄せる
  const tipLeft = hy === null ? 0 : Math.min(80, Math.max(20, (x(hy) / W) * 100));
  return (
    <div className="lp-chart">
      <ul className="lp-chart-legend" aria-label="凡例">
        {results.map((r, i) => (
          <li key={r.plan.id}>
            <span className="lp-chart-key" style={{ background: SERIES[i] }} aria-hidden />
            {r.plan.name}
          </li>
        ))}
      </ul>
      <div className="lp-chart-box" ref={boxRef}>
        <svg
          ref={svgRef}
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label="案ごとの、年ごとの残高の見通し(万円)"
          tabIndex={0}
          onPointerMove={(e) => setHover(yearAt(e.clientX))}
          onPointerDown={(e) => setHover(yearAt(e.clientX))}
          onPointerLeave={() => setHover(null)}
          onKeyDown={(e) => {
            if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
            e.preventDefault();
            const cur = hover ?? years[0];
            setHover(Math.max(years[0], Math.min(years[years.length - 1], cur + (e.key === "ArrowRight" ? 1 : -1))));
          }}
          onBlur={() => setHover(null)}
        >
          {ticks.map((t) => (
            <g key={t}>
              <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} className={t === 0 ? "lp-chart-zero" : "lp-chart-grid"} />
              <text x={PAD.l - 6} y={y(t) + 4} textAnchor="end" className="lp-chart-tick">
                {t.toLocaleString("ja-JP")}万
              </text>
            </g>
          ))}
          {decades.map((d) => (
            <text key={d} x={x(d)} y={H - 8} textAnchor="middle" className="lp-chart-tick">
              {d}
            </text>
          ))}
          {results.map((r, i) => (
            <polyline
              key={r.plan.id}
              points={r.rows.map((row) => `${x(row.year).toFixed(1)},${y(row.balance / 10000).toFixed(1)}`).join(" ")}
              className="lp-chart-line"
              style={{ stroke: SERIES[i] }}
            />
          ))}
          {hy !== null && (
            <g>
              <line x1={x(hy)} x2={x(hy)} y1={PAD.t} y2={H - PAD.b} className="lp-chart-cross" />
              {results.map((r, i) => {
                const row = r.rows.find((v) => v.year === hy);
                return row ? <circle key={r.plan.id} cx={x(hy)} cy={y(row.balance / 10000)} r={4} className="lp-chart-dot" style={{ fill: SERIES[i] }} /> : null;
              })}
            </g>
          )}
        </svg>
        {hy !== null && (
          <div className="lp-chart-tip" role="status" style={{ left: `${tipLeft}%` }}>
            <b>
              {hy}年{birth !== null ? `(${hy - birth}歳)` : ""}
            </b>
            {results.map((r, i) => {
              const row = r.rows.find((v) => v.year === hy);
              return (
                <span key={r.plan.id}>
                  <span className="lp-chart-key" style={{ background: SERIES[i] }} aria-hidden />
                  {r.plan.name} {row ? manLabel(row.balance) : "—"}
                </span>
              );
            })}
          </div>
        )}
      </div>
      <p className="small muted">グラフに触れるか、矢印のキーで年を動かすと、その年の残高を出します。</p>
    </div>
  );
}

export default function LifeplanPlans({
  people,
  money,
  plans,
  choices,
  thisYear,
  roadmapPlanId,
  onPlans,
  onChoices,
  onRoadmap,
}: {
  people: LifePerson[];
  money: MoneySettings | null;
  plans: WorkPlan[];
  choices: PlanChoice[];
  thisYear: number;
  roadmapPlanId: number;
  onPlans: (p: WorkPlan[]) => void;
  onChoices: (c: PlanChoice[]) => void;
  onRoadmap: (p: WorkPlan) => void;
}) {
  const [drafts, setDrafts] = useState<DraftPlan[]>(() => plans.map(draftOf));
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [seenPlans, setSeenPlans] = useState(plans);
  // 残した案が読み直された時は、書きかけでなければ欄を作り直す
  if (seenPlans !== plans) {
    setSeenPlans(plans);
    if (!dirty) setDrafts(plans.map(draftOf));
  }

  const working = useMemo(() => drafts.map(planOf), [drafts]);
  const results = useMemo(() => (money ? comparePlans(people, money, working, thisYear) : []), [people, money, working, thisYear]);
  const anchor = anchorOf(people);
  const birth = anchor ? birthYearOf(anchor) : null;
  const chosen = choices.find((c) => c.year === thisYear) ?? null;

  const edit = (fn: (xs: DraftPlan[]) => DraftPlan[]) => {
    setDrafts(fn);
    setDirty(true);
  };
  const setPlan = (key: string, patch: Partial<DraftPlan>) => edit((xs) => xs.map((d) => (d.key === key ? { ...d, ...patch } : d)));
  const setPeriod = (key: string, i: number, patch: Partial<DraftPeriod>) =>
    edit((xs) => xs.map((d) => (d.key === key ? { ...d, periods: d.periods.map((p, k) => (k === i ? { ...p, ...patch } : p)) } : d)));

  const save = async () => {
    setBusy(true);
    const body = {
      plans: drafts.map((d) => ({
        id: d.id,
        name: d.name,
        periods: d.periods.map((p) => ({ from: Number(p.from), to: p.to.trim() === "" ? null : Number(p.to), pct: Number(p.pct) })),
      })),
    };
    const res = await fetch("/api/lifeplan/plans", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
    const data = ((await res?.json().catch(() => null)) ?? {}) as { plans?: WorkPlan[]; error?: string };
    setBusy(false);
    if (!res?.ok || !data.plans) {
      setError(data.error ?? "案を残せませんでした。もう一度押してください");
      return;
    }
    setError(null);
    setDirty(false);
    setDrafts(data.plans.map(draftOf));
    onPlans(data.plans);
    showToast({ text: "案を残しました" });
  };
  const choose = async (planId: number | null) => {
    const res = await fetch("/api/lifeplan/plans/choice", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ year: thisYear, planId }) }).catch(() => null);
    const data = ((await res?.json().catch(() => null)) ?? {}) as { choices?: PlanChoice[]; error?: string };
    if (!res?.ok || !data.choices) {
      showToast({ text: data.error ?? "印を付けられませんでした", tone: "error" });
      return;
    }
    onChoices(data.choices);
  };

  return (
    <section className="lp-card" aria-label="働き方の案">
      <h2 className="lp-h2">働き方の案</h2>
      <p className="lp-hint">案ごとに、今の手取りの何%になるかを年で区切って入れます。休む年は0%です。手取りの額は「お金の見通し」の1か所だけで、直すとすべての案に効きます。</p>
      {!money ? (
        <p className="small muted">先に「お金の見通し」を残してください。残した金額で案を比べます。</p>
      ) : (
        <>
          {drafts.map((d, i) => (
            <div key={d.key} className="lp-plan" aria-label={`案${i + 1}`}>
              <div className="lp-plan-head">
                <span className="lp-chart-key" style={{ background: SERIES[i + 1] }} aria-hidden />
                <input value={d.name} onChange={(e) => setPlan(d.key, { name: e.target.value })} aria-label={`案${i + 1}の名前`} maxLength={20} />
                <button className="lp-link small" onClick={() => edit((xs) => xs.filter((x) => x.key !== d.key))} aria-label={`案${i + 1}を外す`}>
                  外す
                </button>
              </div>
              {d.periods.map((p, k) => (
                <div key={k} className="lp-period">
                  <input inputMode="numeric" value={p.from} onChange={(e) => setPeriod(d.key, k, { from: e.target.value.replace(/\D/g, "").slice(0, 4) })} aria-label={`案${i + 1}の区切り${k + 1}の始まりの年`} />
                  <span>年〜</span>
                  <input inputMode="numeric" value={p.to} placeholder="ずっと" onChange={(e) => setPeriod(d.key, k, { to: e.target.value.replace(/\D/g, "").slice(0, 4) })} aria-label={`案${i + 1}の区切り${k + 1}の終わりの年`} />
                  <span>年 手取りの</span>
                  <input inputMode="numeric" value={p.pct} onChange={(e) => setPeriod(d.key, k, { pct: e.target.value.replace(/\D/g, "").slice(0, 3) })} aria-label={`案${i + 1}の区切り${k + 1}の割合`} />
                  <span>%</span>
                  <button className="lp-link small" onClick={() => setPlan(d.key, { periods: d.periods.filter((_, j) => j !== k) })} aria-label={`案${i + 1}の区切り${k + 1}を外す`}>
                    外す
                  </button>
                </div>
              ))}
              <button className="lp-link small" onClick={() => setPlan(d.key, { periods: [...d.periods, { from: String(thisYear + 1), to: "", pct: "100" }] })}>
                区切りを足す
              </button>
            </div>
          ))}
          {drafts.length < PLANS_MAX && (
            <div className="lp-actions lp-presets">
              <span className="small muted">案を足す:</span>
              {presets(thisYear).map((p) => (
                <button
                  key={p.name}
                  className="btn small"
                  disabled={drafts.some((d) => d.name === p.name)}
                  onClick={() => edit((xs) => [...xs, { ...draftOf({ id: 0, ...p }), key: `n${Date.now()}${p.name}`, id: null }])}
                >
                  {p.name}
                </button>
              ))}
              <button className="btn small" onClick={() => edit((xs) => [...xs, { key: `n${Date.now()}`, id: null, name: `案${xs.length + 1}`, periods: [{ from: String(thisYear + 1), to: "", pct: "100" }] }])}>
                白紙の案
              </button>
            </div>
          )}
          <div className="lp-actions">
            <button className="btn primary small" onClick={save} disabled={busy || !dirty}>
              案を残す
            </button>
            {dirty && <span className="small muted">まだ残していません。比べる表とグラフは入力中の値で出しています</span>}
          </div>
          {error && (
            <p className="lp-error" role="alert">
              {error}
            </p>
          )}

          <h3 className="lp-h3">比べる</h3>
          <div className="lp-plan-scroll">
            <table className="lp-plan-table" aria-label="案ごとの残高の比べ">
              <thead>
                <tr>
                  <th scope="col">案</th>
                  <th scope="col">一番少ない年</th>
                  <th scope="col">65歳の時</th>
                  <th scope="col">90歳の時</th>
                  <th scope="col">年表に出す</th>
                  <th scope="col">{thisYear}年に選ぶ</th>
                </tr>
              </thead>
              <tbody>
                {results.map((r, i) => {
                  const saved = r.plan.id >= 0;
                  const isChosen = chosen?.planId === r.plan.id && saved;
                  return (
                    <tr key={r.plan.id} className={isChosen ? "is-chosen" : undefined}>
                      <th scope="row">
                        <span className="lp-chart-key" style={{ background: SERIES[i] }} aria-hidden />
                        {r.plan.name}
                      </th>
                      <td className={r.lowest && r.lowest.balance < 0 ? "lp-minus" : undefined}>{r.lowest ? `${r.lowest.year}年 ${manLabel(r.lowest.balance)}` : "—"}</td>
                      <td className={r.at65 !== null && r.at65 < 0 ? "lp-minus" : undefined}>{r.at65 === null ? "—" : manLabel(r.at65)}</td>
                      <td className={r.at90 !== null && r.at90 < 0 ? "lp-minus" : undefined}>{r.at90 === null ? "—" : manLabel(r.at90)}</td>
                      <td>
                        <input type="radio" name="lp-roadmap-plan" checked={roadmapPlanId === r.plan.id} disabled={!saved} onChange={() => onRoadmap(r.plan)} aria-label={`${r.plan.name}を年表に出す`} />
                      </td>
                      <td>
                        {isChosen ? (
                          <button className="lp-link small" onClick={() => choose(null)} aria-label={`${r.plan.name}の印を外す`}>
                            ✓ 選んだ(外す)
                          </button>
                        ) : (
                          <button className="lp-link small" disabled={!saved || dirty} onClick={() => choose(r.plan.id)} aria-label={`${thisYear}年は${r.plan.name}にする`}>
                            この案にする
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <PlanChart results={results} birth={birth} />
          <p className="small muted">年金は、どの案でも同じに数えています。働く時間を減らすと年金が減る分は、まだ入れていません。</p>

          {choices.length > 0 && (
            <>
              <h3 className="lp-h3">選んだ案の記録</h3>
              <ul className="lp-choices">
                {choices.map((c) => (
                  <li key={c.year}>
                    <b>{c.year}年</b> {c.name}
                    {c.periods.length > 0 && <span className="small muted">({c.periods.map((p) => `${p.from}〜${p.to ?? ""}年 ${p.pct}%`).join("・")})</span>}
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </section>
  );
}


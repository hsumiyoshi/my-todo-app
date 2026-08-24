"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { STATUS_LABELS } from "./types";

interface Stats {
  today: string;
  kpis: {
    completedThisWeek: number;
    completedPrevWeek: number;
    openCount: number;
    inboxCount: number;
    inboxAvgDays: number | null;
    aiShare30d: number | null;
  };
  daily: { date: string; human: number; ai: number }[];
  scatter: { id: string; title: string; estimateMin: number; actualMin: number }[];
  tags: { tag: string; count: number }[];
  statuses: { status: string; count: number }[];
}

interface Tip {
  x: number;
  y: number;
  lines: string[];
}

/** 上端のみ4px角丸・ベースライン側は直角の矩形パス */
function roundedTopRect(x: number, y: number, w: number, h: number): string {
  const r = Math.min(4, h / 2, w / 2);
  return `M${x},${y + h} L${x},${y + r} Q${x},${y} ${x + r},${y} L${x + w - r},${y} Q${x + w},${y} ${x + w},${y + r} L${x + w},${y + h} Z`;
}

function niceMax(value: number): number {
  if (value <= 4) return 4;
  const pow = Math.pow(10, Math.floor(Math.log10(value)));
  for (const m of [1, 2, 4, 5, 10]) {
    if (value <= m * pow) return m * pow;
  }
  return 10 * pow;
}

function DailyChart({ daily }: { daily: Stats["daily"] }) {
  const [tip, setTip] = useState<Tip | null>(null);
  const width = 660;
  const height = 190;
  const pad = { left: 30, right: 6, top: 8, bottom: 22 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const maxTotal = niceMax(Math.max(1, ...daily.map((d) => d.human + d.ai)));
  const slot = plotW / daily.length;
  const barW = Math.min(24, slot - 4);
  const yOf = (v: number) => pad.top + plotH * (1 - v / maxTotal);
  const ticks = [0, maxTotal / 2, maxTotal];

  return (
    <div className="chart-wrap">
      <svg width={width} height={height} role="img" aria-label="日別完了数">
        {ticks.map((t) => (
          <g key={t}>
            <line
              x1={pad.left}
              x2={width - pad.right}
              y1={yOf(t)}
              y2={yOf(t)}
              className={t === 0 ? "viz-baseline" : "viz-grid"}
            />
            <text x={pad.left - 6} y={yOf(t) + 4} textAnchor="end" className="viz-tick">
              {t}
            </text>
          </g>
        ))}
        {daily.map((d, i) => {
          const x = pad.left + i * slot + (slot - barW) / 2;
          const humanH = (d.human / maxTotal) * plotH;
          const aiH = (d.ai / maxTotal) * plotH;
          const baseline = pad.top + plotH;
          const gap = d.human > 0 && d.ai > 0 ? 2 : 0;
          // 下段: 人間(青)、上段: AI(橙)。上端のみ角丸
          const humanY = baseline - humanH;
          const aiY = humanY - gap - aiH;
          const isFirstOfWeek = i % 7 === 0;
          return (
            <g key={d.date}>
              {d.human > 0 &&
                (d.ai > 0 ? (
                  <rect x={x} y={humanY} width={barW} height={humanH} className="viz-s1" />
                ) : (
                  <path d={roundedTopRect(x, humanY, barW, humanH)} className="viz-s1" />
                ))}
              {d.ai > 0 && <path d={roundedTopRect(x, aiY, barW, aiH)} className="viz-s2" />}
              {isFirstOfWeek && (
                <text x={x + barW / 2} y={height - 6} textAnchor="middle" className="viz-tick">
                  {d.date.slice(5)}
                </text>
              )}
              <rect
                x={pad.left + i * slot}
                y={pad.top}
                width={slot}
                height={plotH}
                fill="transparent"
                onMouseMove={(e) => {
                  const host = (e.currentTarget.ownerSVGElement?.parentElement as HTMLElement)
                    ?.getBoundingClientRect();
                  if (!host) return;
                  setTip({
                    x: e.clientX - host.left + 12,
                    y: e.clientY - host.top - 10,
                    lines: [d.date, `人間 ${d.human} / AI ${d.ai}`],
                  });
                }}
                onMouseLeave={() => setTip(null)}
              />
            </g>
          );
        })}
      </svg>
      {tip && (
        <div className="viz-tooltip" style={{ left: tip.x, top: tip.y }}>
          {tip.lines.map((line) => (
            <div key={line}>{line}</div>
          ))}
        </div>
      )}
      <div className="viz-legend">
        <span>
          <i className="swatch s1" />
          人間
        </span>
        <span>
          <i className="swatch s2" />
          AI
        </span>
      </div>
      <details className="viz-table">
        <summary>表で見る</summary>
        <table>
          <thead>
            <tr>
              <th>日付</th>
              <th>人間</th>
              <th>AI</th>
            </tr>
          </thead>
          <tbody>
            {daily
              .filter((d) => d.human + d.ai > 0)
              .map((d) => (
                <tr key={d.date}>
                  <td>{d.date}</td>
                  <td>{d.human}</td>
                  <td>{d.ai}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}

function EstimateScatter({ scatter }: { scatter: Stats["scatter"] }) {
  const [tip, setTip] = useState<Tip | null>(null);
  if (scatter.length === 0) {
    return <p className="hint">見積りと実績の両方が入力された完了タスクがまだありません</p>;
  }
  const width = 320;
  const height = 240;
  const pad = { left: 40, right: 12, top: 10, bottom: 30 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const maxVal = niceMax(Math.max(...scatter.flatMap((p) => [p.estimateMin, p.actualMin])));
  const xOf = (v: number) => pad.left + (v / maxVal) * plotW;
  const yOf = (v: number) => pad.top + plotH * (1 - v / maxVal);
  const ticks = [0, maxVal / 2, maxVal];

  return (
    <div className="chart-wrap">
      <svg width={width} height={height} role="img" aria-label="見積り対実績">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.left} x2={width - pad.right} y1={yOf(t)} y2={yOf(t)} className={t === 0 ? "viz-baseline" : "viz-grid"} />
            <line x1={xOf(t)} x2={xOf(t)} y1={pad.top} y2={pad.top + plotH} className={t === 0 ? "viz-baseline" : "viz-grid"} />
            <text x={pad.left - 6} y={yOf(t) + 4} textAnchor="end" className="viz-tick">{t}</text>
            <text x={xOf(t)} y={height - 14} textAnchor="middle" className="viz-tick">{t}</text>
          </g>
        ))}
        {/* 基準線: 実績 = 見積り */}
        <line x1={xOf(0)} y1={yOf(0)} x2={xOf(maxVal)} y2={yOf(maxVal)} className="viz-refline" />
        {scatter.map((p) => (
          <circle
            key={p.id}
            cx={xOf(p.estimateMin)}
            cy={yOf(p.actualMin)}
            r={5}
            className="viz-dot"
            onMouseMove={(e) => {
              const host = (e.currentTarget.ownerSVGElement?.parentElement as HTMLElement)
                ?.getBoundingClientRect();
              if (!host) return;
              setTip({
                x: e.clientX - host.left + 12,
                y: e.clientY - host.top - 10,
                lines: [p.title, `見積 ${p.estimateMin}分 / 実績 ${p.actualMin}分`],
              });
            }}
            onMouseLeave={() => setTip(null)}
          />
        ))}
        <text x={width / 2} y={height - 2} textAnchor="middle" className="viz-tick">
          見積り(分)
        </text>
        <text x={10} y={height / 2} textAnchor="middle" className="viz-tick" transform={`rotate(-90 10 ${height / 2})`}>
          実績(分)
        </text>
      </svg>
      {tip && (
        <div className="viz-tooltip" style={{ left: tip.x, top: tip.y }}>
          {tip.lines.map((line) => (
            <div key={line}>{line}</div>
          ))}
        </div>
      )}
    </div>
  );
}

function HBarList({ rows }: { rows: { label: string; count: number }[] }) {
  if (rows.length === 0) return <p className="hint">データがまだありません</p>;
  const max = Math.max(...rows.map((r) => r.count));
  return (
    <div className="hbar-list">
      {rows.map((row) => (
        <div key={row.label} className="hbar-row">
          <span className="hbar-label">{row.label}</span>
          <div className="hbar-track">
            <div className="hbar-fill" style={{ width: `${(row.count / max) * 100}%` }} />
          </div>
          <span className="hbar-value">{row.count}</span>
        </div>
      ))}
    </div>
  );
}

export default function StatsDashboard() {
  const router = useRouter();
  const [stats, setStats] = useState<Stats | null>(null);

  useEffect(() => {
    (async () => {
      const res = await fetch("/api/stats");
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      setStats(await res.json());
    })();
  }, [router]);

  if (!stats) return <div className="empty">読み込み中…</div>;

  const { kpis } = stats;
  const delta = kpis.completedThisWeek - kpis.completedPrevWeek;

  return (
    <>
      <h1 className="view-title">統計</h1>
      <div className="kpi-row">
        <div className="kpi-tile">
          <div className="kpi-label">直近7日の完了</div>
          <div className="kpi-value">{kpis.completedThisWeek}</div>
          <div className={`kpi-delta ${delta >= 0 ? "up" : "down"}`}>
            {delta >= 0 ? "+" : ""}
            {delta} vs 前の7日
          </div>
        </div>
        <div className="kpi-tile">
          <div className="kpi-label">オープンタスク</div>
          <div className="kpi-value">{kpis.openCount}</div>
        </div>
        <div className="kpi-tile">
          <div className="kpi-label">インボックス滞留</div>
          <div className="kpi-value">{kpis.inboxCount}</div>
          <div className="kpi-delta">
            {kpis.inboxAvgDays !== null ? `平均 ${kpis.inboxAvgDays.toFixed(1)} 日` : ""}
          </div>
        </div>
        <div className="kpi-tile">
          <div className="kpi-label">AI処理比率(30日)</div>
          <div className="kpi-value">
            {kpis.aiShare30d !== null ? `${Math.round(kpis.aiShare30d * 100)}%` : "—"}
          </div>
        </div>
      </div>

      <section className="chart-card">
        <h2>完了数の推移(28日)</h2>
        <DailyChart daily={stats.daily} />
      </section>

      <div className="chart-grid">
        <section className="chart-card">
          <h2>見積り vs 実績</h2>
          <EstimateScatter scatter={stats.scatter} />
        </section>
        <section className="chart-card">
          <h2>タグ別完了(30日)</h2>
          <HBarList rows={stats.tags.map((t) => ({ label: `#${t.tag}`, count: t.count }))} />
          <h2 style={{ marginTop: 20 }}>オープンタスクの内訳</h2>
          <HBarList
            rows={stats.statuses
              .filter((s) => s.count > 0)
              .map((s) => ({ label: STATUS_LABELS[s.status] ?? s.status, count: s.count }))}
          />
        </section>
      </div>
    </>
  );
}

"use client";

import AttentionBell from "./AttentionBell";
import { useEffect, useRef, useState } from "react";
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
    unreviewedCount: number;
    reviewApproved30d: number;
    reviewRejected30d: number;
    reviewPassRate30d: number | null;
    reviewWithdrawn30d: number;
    reviewTakenOver30d?: number;
    reviewAvgHours30d: number | null;
    openQuestions: number;
    questionAvgResponseHours: number | null;
    push7d?: { events: number; pushes: number; seen: number; bundled: number; undelivered?: number };
  };
  daily: { date: string; human: number; ai: number }[];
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
  const wrapRef = useRef<HTMLDivElement>(null);
  // 狭い画面では横スクロールになる。見たいのは直近なので右端(今日)から見せる
  useEffect(() => {
    const el = wrapRef.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [daily]);
  const width = 660;
  const height = 190;
  // 右端の「今日」を棒の中央に置くので、はみ出す分だけ右を空ける
  const pad = { left: 30, right: 14, top: 8, bottom: 22 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const maxTotal = niceMax(Math.max(1, ...daily.map((d) => d.human + d.ai)));
  const slot = plotW / daily.length;
  const barW = Math.min(24, slot - 4);
  const yOf = (v: number) => pad.top + plotH * (1 - v / maxTotal);
  const ticks = [0, maxTotal / 2, maxTotal];

  // 縦軸の目盛り・凡例・表は横スクロールの外に置く。中に入れると、右端(今日)へ寄せた時に左へ流れて見えなくなる
  return (
    <div className="chart-box">
      <div className="chart-row">
        <svg
          className="chart-axis"
          width={pad.left}
          height={height}
          aria-hidden="true"
        >
          {ticks.map((t) => (
            <text
              key={t}
              x={pad.left - 6}
              y={yOf(t) + 4}
              textAnchor="end"
              className="viz-tick"
            >
              {t}
            </text>
          ))}
        </svg>
        <div className="chart-wrap" ref={wrapRef}>
          <svg
            width={width - pad.left + 28}
            height={height}
            viewBox={`${pad.left - 28} 0 ${width - pad.left + 28} ${height}`}
            role="img"
            aria-label="日別完了数"
          >
            {ticks.map((t) => (
              <g key={t}>
                <line
                  x1={pad.left}
                  x2={width - pad.right}
                  y1={yOf(t)}
                  y2={yOf(t)}
                  className={t === 0 ? "viz-baseline" : "viz-grid"}
                />
              </g>
            ))}
            {daily.map((d, i) => {
              const x = pad.left + i * slot + (slot - barW) / 2;
              const humanH = (d.human / maxTotal) * plotH;
              const aiH = (d.ai / maxTotal) * plotH;
              const baseline = pad.top + plotH;
              const gap = d.human > 0 && d.ai > 0 ? 2 : 0;
              // 下段: 自分(青)、上段: AI(橙)。上端のみ角丸
              const humanY = baseline - humanH;
              const aiY = humanY - gap - aiH;
              const isFirstOfWeek = i % 7 === 0;
          // 右端(今日)にも印を付ける。週の頭だけだと、最新の棒がいつの物か分からない
          const isToday = i === daily.length - 1;
              return (
                <g key={d.date}>
                  {d.human > 0 &&
                    (d.ai > 0 ? (
                      <rect
                        x={x}
                        y={humanY}
                        width={barW}
                        height={humanH}
                        className="viz-s1"
                      />
                    ) : (
                      <path
                        d={roundedTopRect(x, humanY, barW, humanH)}
                        className="viz-s1"
                      />
                    ))}
                  {d.ai > 0 && (
                    <path
                      d={roundedTopRect(x, aiY, barW, aiH)}
                      className="viz-s2"
                    />
                  )}
                  {isToday && !isFirstOfWeek && (
                <text x={x + barW / 2} y={height - 6} textAnchor="middle" className="viz-tick">
                  今日
                </text>
              )}
              {isFirstOfWeek && (
                    <text
                      x={x + barW / 2}
                      y={height - 6}
                      textAnchor="middle"
                      className="viz-tick"
                    >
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
                      const wrap = e.currentTarget.ownerSVGElement
                        ?.parentElement as HTMLElement | null;
                      const host = wrap?.getBoundingClientRect();
                      if (!wrap || !host) return;
                      setTip({
                        // 横スクロール中でも指の位置に出す(ツールチップはスクロール内容の座標で置く)
                        x: e.clientX - host.left + wrap.scrollLeft + 12,
                        y: e.clientY - host.top - 10,
                        lines: [d.date, `自分 ${d.human} / AI ${d.ai}`],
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
        </div>
      </div>
      <div className="viz-legend">
        <span>
          <i className="swatch s1" />
          自分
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
              <th>自分</th>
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

function HBarList({ rows }: { rows: { label: string; count: number }[] }) {
  if (rows.length === 0) return <p className="hint">データがまだありません</p>;
  const max = Math.max(...rows.map((r) => r.count));
  return (
    <div className="hbar-list">
      {rows.map((row) => (
        <div key={row.label} className="hbar-row">
          <span className="hbar-label">{row.label}</span>
          <div className="hbar-track">
            <div
              className="hbar-fill"
              style={{ width: `${(row.count / max) * 100}%` }}
            />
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
      <div className="page-header">
        <h1 className="view-title">統計</h1>
        <div className="header-tools">
          <AttentionBell />
        </div>
      </div>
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
          <div className="kpi-label">未完了タスク</div>
          <div className="kpi-value">{kpis.openCount}</div>
        </div>
        <div className="kpi-tile">
          <div className="kpi-label">Inbox 滞留</div>
          <div className="kpi-value">{kpis.inboxCount}</div>
          <div className="kpi-delta">
            {kpis.inboxAvgDays !== null
              ? `平均 ${kpis.inboxAvgDays.toFixed(1)} 日`
              : ""}
          </div>
        </div>
        <div className="kpi-tile">
          <div className="kpi-label">AI処理比率(30日)</div>
          <div className="kpi-value">
            {kpis.aiShare30d !== null
              ? `${Math.round(kpis.aiShare30d * 100)}%`
              : "—"}
          </div>
          <div className="kpi-delta">
            {kpis.reviewPassRate30d !== null
              ? `報告をそのまま完了にした割合 ${Math.round(kpis.reviewPassRate30d * 100)}%`
              : "30日の報告への判断 0件"}
          </div>
        </div>
        <div className="kpi-tile">
          <div className="kpi-label">完了にするか選ぶ報告</div>
          <div className="kpi-value">{kpis.unreviewedCount}</div>
          <div className="kpi-delta">
            30日: 完了{kpis.reviewApproved30d} / 続けて依頼{kpis.reviewRejected30d} / 取り下げ{kpis.reviewWithdrawn30d}
            {!!kpis.reviewTakenOver30d && ` / 自分で続ける${kpis.reviewTakenOver30d}`}
            {kpis.reviewAvgHours30d !== null &&
              ` / 選ぶまで 平均${kpis.reviewAvgHours30d < 1 ? `${Math.round(kpis.reviewAvgHours30d * 60)}分` : `${kpis.reviewAvgHours30d.toFixed(1)}時間`}`}
          </div>
        </div>
        <div className="kpi-tile">
          <div className="kpi-label">未回答の質問</div>
          <div className="kpi-value">{kpis.openQuestions}</div>
          <div className="kpi-delta">
            {kpis.questionAvgResponseHours !== null
              ? `平均応答 ${kpis.questionAvgResponseHours < 1 ? `${Math.round(kpis.questionAvgResponseHours * 60)}分` : `${kpis.questionAvgResponseHours.toFixed(1)}時間`}`
              : ""}
          </div>
        </div>
        {/* 通知の数(#646)。AIの質問・報告・返信が何件あり、端末へ何通送ったか。見直しが効いたかを見る */}
        {kpis.push7d && (
          <div className="kpi-tile" data-kpi="push7d">
            <div className="kpi-label">AIからの通知(7日)</div>
            <div className="kpi-value">{kpis.push7d.pushes}通</div>
            <div className="kpi-delta">
              出来事 {kpis.push7d.events}件 / まとめた {kpis.push7d.bundled} / 見たので送らない {kpis.push7d.seen}
              {/* どの届け先にも届かなかった通知(#1122)。0 でない時だけ出す */}
              {!!kpis.push7d.undelivered && <span className="kpi-warn"> / 届かなかった {kpis.push7d.undelivered}</span>}
            </div>
          </div>
        )}
      </div>

      <section className="chart-card">
        <h2>完了数の推移(28日)</h2>
        <DailyChart daily={stats.daily} />
      </section>

      <div className="chart-grid">
        <section className="chart-card">
          <h2>タグ別完了(30日)</h2>
          <HBarList
            rows={stats.tags.map((t) => ({
              label: `#${t.tag}`,
              count: t.count,
            }))}
          />
        </section>
        <section className="chart-card">
          <h2>未完了の内訳</h2>
          <HBarList
            rows={stats.statuses
              .filter((s) => s.count > 0)
              .map((s) => ({
                label: STATUS_LABELS[s.status] ?? s.status,
                count: s.count,
              }))}
          />
        </section>
      </div>
    </>
  );
}

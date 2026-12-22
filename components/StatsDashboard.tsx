"use client";

import AttentionBell from "./AttentionBell";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { STATUS_LABELS } from "./types";
import type { ReplyStats, ReplyWindow } from "@/lib/replyStats";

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
  replies?: ReplyStats;
  daily: { date: string; human: number; ai: number }[];
  tags: { tag: string; count: number }[];
  statuses: { status: string; count: number }[];
}

interface Tip {
  x: number;
  y: number;
  lines: string[];
}

/** 待った時間。1時間までは分、1日までは時間、それより長ければ日で書く */
function waitText(min: number | null): string {
  if (min === null) return "—";
  if (min < 60) return `${Math.round(min)}分`;
  if (min < 1440) return `${(min / 60).toFixed(1)}時間`;
  return `${(min / 1440).toFixed(1)}日`;
}
const dayText = (iso: string) => new Date(iso).toLocaleDateString("ja-JP", { month: "numeric", day: "numeric" });
/** 数と、報告の数に占める割合 */
const share = (n: number, of: number) => (of === 0 ? `${n}` : `${n}(${Math.round((n / of) * 100)}%)`);

/** AI の報告・質問への返し方(#1625)。選択肢を付ける前と後を並べる */
function ReplyTable({ replies }: { replies: ReplyStats }) {
  const { before, now, topics } = replies;
  const rows: [string, (w: ReplyWindow) => string][] = [
    ["AI の報告", (w) => `${w.reports}`],
    ["押して返した", (w) => share(w.tapped, w.reports)],
    ["文を打って返した", (w) => share(w.typed, w.reports)],
    ["そのまま「完了にする」", (w) => share(w.closed, w.reports)],
    ["返すまでの時間(真ん中の値)", (w) => waitText(w.medianMin)],
    ["返すまでに1時間を越えた", (w) => share(w.long, w.reports)],
    ["返す前に秘書の案が付いた", (w) => share(w.drafted, w.reports)],
    ["「あとで」にした回数", (w) => (w.later === null ? "—" : `${w.later}`)],
    ["質問を選択肢から答えた", (w) => (w.answered === 0 ? "—" : share(w.answeredByOption, w.answered))],
  ];
  return (
    <>
      <table className="reply-stats">
        <thead>
          <tr>
            <th scope="col">返し方</th>
            {before && (
              <th scope="col">
                前<span className="reply-stats-days">{dayText(before.from)}〜{dayText(new Date(Date.parse(before.to) - 1).toISOString())}</span>
              </th>
            )}
            <th scope="col">
              {before ? "後" : "直近14日"}
              <span className="reply-stats-days">{dayText(now.from)}〜</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, value]) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              {before && <td>{value(before)}</td>}
              <td>{value(now)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="reply-stats-note">
        {before ? "前は、報告に選択肢が付く前の14日です。「あとで」の回数は、前の期間では数えていません。" : "報告に選択肢が付くと、付く前の14日と並べて出します。"}
      </p>
      {topics.length > 0 && (
        <table className="reply-stats" aria-label="手が止まった話">
          <thead>
            <tr>
              <th scope="col">手が止まった話</th>
              <th scope="col">打った</th>
              <th scope="col">あとで</th>
              <th scope="col">返すまで</th>
            </tr>
          </thead>
          <tbody>
            {topics.map((t) => (
              <tr key={t.name}>
                <th scope="row">{t.name}</th>
                <td>{t.typed}</td>
                <td>{t.later}</td>
                <td>{waitText(t.medianMin)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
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

      {stats.replies && (
        <section className="chart-card" data-part="replies">
          <h2>AI の報告への返し方</h2>
          <ReplyTable replies={stats.replies} />
        </section>
      )}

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

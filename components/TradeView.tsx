"use client";

import { useCallback, useEffect, useState } from "react";
import AttentionBell from "./AttentionBell";
import TradeChart from "./TradeChart";
import { agoLabel, holdLabel, jstShort, money, orderLabel, priceText, reasonLabel, sideLabel, signed, tradeStats } from "./tradeFormat";
import type { BoardSymbol, EquityPoint, MarketNotes, Review, Trade, TradeSummary } from "@/lib/trade/model";

/**
 * トレードの記録と振り返り(#892)。二人三脚のサーバーを、ページを開くたびに読んで出す(このアプリのデータベースには残さない)。
 * 上から: 口座と損の線までの残り → 有効証拠金の推移 → 持っている物・置いてある注文 → 売買の記録と AI の見解 → 週のまとめ →
 * 相場の様子(会議の情報) → 盤面の数字(押した時だけ読む) → 知らせ。
 * 買う・売るの案や合図は出さない(サーバーの決まり AD-11)。口座の番号は末尾3桁だけ
 */

type Part<T> = { data: T | null; at: number | null; stale: boolean; error: string };
const EMPTY = { data: null, at: null, stale: false, error: "" };

async function readPart<T>(part: string, query = ""): Promise<Part<T>> {
  const res = await fetch(`/api/trade/${part}${query}`).catch(() => null);
  const body = (await res?.json().catch(() => null)) as { data?: T; at?: number; stale?: boolean; error?: string } | null;
  if (!res?.ok || !body || body.data === undefined) return { ...EMPTY, error: body?.error ?? "読めませんでした。電波を確かめてください" };
  return { data: body.data, at: body.at ?? null, stale: !!body.stale, error: "" };
}

const tone = (pct: number | null | undefined, warn: number | null | undefined) =>
  typeof pct === "number" && typeof warn === "number" && pct <= warn ? " warn" : "";

function Stale({ p }: { p: Part<unknown> }) {
  if (p.error) return <p className="tr-error">{p.error}</p>;
  if (p.stale) return <p className="tr-note">サーバーを読む回数が上限のため、少し前に読んだ物を出しています</p>;
  return null;
}

function ReviewBox({ r }: { r: Review }) {
  return (
    <div className="tr-review">
      <p className="tr-review-text">{r.text}</p>
      {r.measures.length > 0 && (
        <ul className="tr-measures">
          {r.measures.map((m, i) => (
            <li key={i}>
              {m.name} <b>{m.value}</b>
              {m.unit ? ` ${m.unit}` : ""}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Setup() {
  return (
    <section className="tr-card tr-setup" aria-label="まだつないでいません">
      <h2 className="tr-h2">まだ二人三脚のサーバーとつないでいません</h2>
      <p>このページは、二人三脚のサーバーを「見る鍵」で読みます。見る鍵が、このアプリの設定に入るとつながります。</p>
      <p>入れ方は、#892 の報告に書きました。鍵の値は、タスクやコメントに書かないでください。</p>
    </section>
  );
}

export default function TradeView() {
  const [connected, setConnected] = useState<boolean | null>(null);
  const [summary, setSummary] = useState<Part<TradeSummary>>(EMPTY);
  const [equity, setEquity] = useState<Part<EquityPoint[]>>(EMPTY);
  const [trades, setTrades] = useState<Part<{ trades: Trade[]; weeks: Review[] }>>(EMPTY);
  const [notes, setNotes] = useState<Part<MarketNotes>>(EMPTY);
  const [board, setBoard] = useState<Part<{ today: string | null; symbols: BoardSymbol[] }> | null>(null);
  const [loading, setLoading] = useState(false);
  const [openTrade, setOpenTrade] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const st = await fetch("/api/trade/status").then((r) => (r.ok ? r.json() : null)).catch(() => null);
    setConnected(!!st?.connected);
    if (st?.connected) {
      const [s, e, t, n] = await Promise.all([readPart<TradeSummary>("summary"), readPart<EquityPoint[]>("equity", "?days=30"), readPart<{ trades: Trade[]; weeks: Review[] }>("trades"), readPart<MarketNotes>("notes")]);
      setSummary(s);
      setEquity(e);
      setTrades(t);
      setNotes(n);
    }
    setLoading(false);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const loadBoard = async () => setBoard(await readPart("board"));

  const s = summary.data;
  const a = s?.account ?? null;
  const l = s?.lines ?? { set: false };
  const stats = trades.data ? tradeStats(trades.data.trades) : null;

  return (
    <>
      <div className="page-header">
        <h1 className="view-title">トレード</h1>
        <div className="header-tools">
          {connected && (
            <button type="button" className="btn small" onClick={() => void load()} disabled={loading}>
              {loading ? "読んでいます…" : "読み直す"}
            </button>
          )}
          <AttentionBell />
        </div>
      </div>
      <div className="tr-wrap">
        <p className="tr-lead">二人三脚のサーバーを、開くたびに読んでいます。このアプリには残しません。売買の案や合図は出しません。</p>
        {connected === null ? (
          <div className="empty">読み込み中…</div>
        ) : !connected ? (
          <Setup />
        ) : (
          <>
            <section className="tr-card" aria-label="口座">
              <h2 className="tr-h2">
                口座 {a?.login ?? ""}
                {summary.at && <span className="tr-at">{jstShort(new Date(summary.at).toISOString())} に読んだ</span>}
              </h2>
              <Stale p={summary} />
              {s && !s.received && <p className="tr-note">サーバーに、口座の便りがまだ届いていません</p>}
              {a && (
                <>
                  <div className="tr-stats">
                    <div>
                      <span>残高</span>
                      <b>{money(a.balance)}</b>
                    </div>
                    <div>
                      <span>有効証拠金</span>
                      <b>{money(a.equity)}</b>
                    </div>
                    <div>
                      <span>含み損益</span>
                      <b className={(a.profit ?? 0) < 0 ? "neg" : (a.profit ?? 0) > 0 ? "pos" : ""}>{signed(a.profit)}</b>
                    </div>
                    {l.set && (
                      <>
                        <div className={`line${tone(l.toMaxLossPct, l.warnPct)}`}>
                          <span>全体の損の線まで</span>
                          <b>{money(l.toMaxLoss)}</b>
                          <small>{l.toMaxLossPct ?? "—"}%</small>
                        </div>
                        <div className={`line${tone(l.toDailyPct, l.warnPct)}`}>
                          <span>1日の損の線まで</span>
                          <b>{money(l.toDaily)}</b>
                          <small>{l.toDailyPct ?? "—"}%</small>
                        </div>
                        {l.target ? (
                          <div className="line">
                            <span>目標まで</span>
                            <b>{money(l.toTarget)}</b>
                            <small>{l.toTargetPct ?? "—"}%</small>
                          </div>
                        ) : null}
                      </>
                    )}
                  </div>
                  <p className="tr-meta">
                    {a.currency}・便り {agoLabel(s?.ageSec)}
                    {(s?.ageSec ?? 0) > 300 && <b className="tr-warn-text">EA の便りが途絶えています</b>}
                    {s?.dealsComplete === false && <b className="tr-warn-text">約定がまだ全部届いていません</b>}
                  </p>
                </>
              )}
            </section>

            <section className="tr-card" aria-label="有効証拠金の推移">
              <h2 className="tr-h2">有効証拠金の推移(30日)</h2>
              <Stale p={equity} />
              {equity.data && (
                <TradeChart
                  points={equity.data}
                  floors={[
                    { label: "全体の損の線", value: l.maxLossFloor, tone: "danger" },
                    { label: "1日の損の線", value: l.dailyFloor, tone: "warn" },
                    { label: "目標", value: l.target || null, tone: "good" },
                  ]}
                />
              )}
            </section>

            {s && (s.positions.length > 0 || s.orders.length > 0) && (
              <section className="tr-card" aria-label="持っている物と置いてある注文">
                <h2 className="tr-h2">持っている物 {s.positions.length}・置いてある注文 {s.orders.length}</h2>
                <div className="tr-scroll">
                  <table className="tr-table">
                    <thead>
                      <tr>
                        <th>銘柄</th>
                        <th>向き</th>
                        <th>ロット</th>
                        <th>値</th>
                        <th>損切り</th>
                        <th>利確</th>
                        <th>損益</th>
                        <th>時刻</th>
                      </tr>
                    </thead>
                    <tbody>
                      {s.positions.map((p) => (
                        <tr key={`p${p.ticket}`}>
                          <td>{p.symbol}</td>
                          <td>{sideLabel(p.side)}</td>
                          <td>{p.volume ?? "—"}</td>
                          <td>
                            {priceText(p.priceOpen, p.digits)}
                            {p.priceCurrent !== null && <span className="tr-now"> → 今 {priceText(p.priceCurrent, p.digits)}</span>}
                          </td>
                          <td>{p.sl === null ? "なし" : priceText(p.sl, p.digits)}</td>
                          <td>{p.tp === null ? "なし" : priceText(p.tp, p.digits)}</td>
                          <td className={(p.profit ?? 0) < 0 ? "neg" : "pos"}>{signed(p.profit)}</td>
                          <td>{jstShort(p.openedAt)}</td>
                        </tr>
                      ))}
                      {s.orders.map((o) => (
                        <tr key={`o${o.ticket}`} className="order">
                          <td>{o.symbol}</td>
                          <td>注文: {orderLabel(o.type)}</td>
                          <td>{o.volume ?? "—"}</td>
                          <td>{priceText(o.price, o.digits)}</td>
                          <td>{o.sl === null ? "なし" : priceText(o.sl, o.digits)}</td>
                          <td>{o.tp === null ? "なし" : priceText(o.tp, o.digits)}</td>
                          <td>—</td>
                          <td>{jstShort(o.placedAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            <section className="tr-card" aria-label="売買の記録">
              <h2 className="tr-h2">売買の記録(90日)</h2>
              <Stale p={trades} />
              {stats && (
                <p className="tr-meta">
                  閉じた売買 {stats.count}回(勝ち {stats.wins}・負け {stats.losses})・合計 <b className={stats.total < 0 ? "neg" : stats.total > 0 ? "pos" : ""}>{signed(stats.total)}</b>
                  {stats.open > 0 && `・持っている物 ${stats.open}`}
                </p>
              )}
              {trades.data && trades.data.trades.length === 0 && <p className="tr-empty">この90日の売買はありません</p>}
              <ul className="tr-trades">
                {trades.data?.trades.map((t) => (
                  <li key={t.positionId} className={`tr-trade${t.closed ? "" : " open"}`}>
                    <button type="button" className="tr-trade-head" onClick={() => setOpenTrade(openTrade === t.positionId ? null : t.positionId)} aria-expanded={openTrade === t.positionId}>
                      <span className="tr-trade-when">{jstShort(t.openedAt)}</span>
                      <span className="tr-trade-sym">{t.symbol}</span>
                      <span>{sideLabel(t.side)}</span>
                      <span>{t.volume}</span>
                      <span className={`tr-trade-pnl ${t.pnl < 0 ? "neg" : t.pnl > 0 ? "pos" : ""}`}>{t.closed ? signed(t.pnl) : "持っている"}</span>
                      <span className="tr-trade-sub">
                        {holdLabel(t.openedAt, t.closedAt)}
                        {t.closeReasons.length > 0 && `・${t.closeReasons.map(reasonLabel).join("・")}`}
                        {t.review && "・見解あり"}
                      </span>
                    </button>
                    {openTrade === t.positionId &&
                      (t.review ? <ReviewBox r={t.review} /> : <p className="tr-note">この売買の AI の見解は、まだありません</p>)}
                  </li>
                ))}
              </ul>
            </section>

            {trades.data && trades.data.weeks.length > 0 && (
              <section className="tr-card" aria-label="週のまとめ">
                <h2 className="tr-h2">週のまとめ</h2>
                {trades.data.weeks.slice(0, 8).map((w) => (
                  <div key={w.week} className="tr-week">
                    <h3>{w.week}</h3>
                    <ReviewBox r={w} />
                  </div>
                ))}
              </section>
            )}

            <section className="tr-card" aria-label="相場の様子">
              <h2 className="tr-h2">
                相場の様子
                {notes.data?.updatedAt && <span className="tr-at">{jstShort(notes.data.updatedAt)} に AI が書いた</span>}
              </h2>
              <Stale p={notes} />
              {notes.data && notes.data.symbols.length === 0 && <p className="tr-empty">会議の情報は、まだありません</p>}
              <div className="tr-notes">
                {notes.data?.symbols.map((n) => (
                  <details key={n.sym} className="tr-note-sym">
                    <summary>
                      <b>{n.sym}</b> {n.move}
                    </summary>
                    {n.ahead && (
                      <p>
                        <span className="tr-label">これからの材料</span>
                        {n.ahead}
                      </p>
                    )}
                    {n.up && (
                      <p>
                        <span className="tr-label">上がる見方</span>
                        {n.up}
                      </p>
                    )}
                    {n.down && (
                      <p>
                        <span className="tr-label">下がる見方</span>
                        {n.down}
                      </p>
                    )}
                  </details>
                ))}
              </div>
              {notes.data && notes.data.glossary.length > 0 && (
                <details className="tr-glossary">
                  <summary>言葉 {notes.data.glossary.length}</summary>
                  <dl>
                    {notes.data.glossary.map((g) => (
                      <div key={g.term}>
                        <dt>{g.term}</dt>
                        <dd>{g.meaning}</dd>
                      </div>
                    ))}
                  </dl>
                </details>
              )}
            </section>

            <section className="tr-card" aria-label="盤面の数字">
              <h2 className="tr-h2">盤面の数字</h2>
              {!board ? (
                <button type="button" className="btn small" onClick={() => void loadBoard()}>
                  盤面の数字を読む(重いので押した時だけ)
                </button>
              ) : (
                <>
                  <Stale p={board} />
                  {board.data && (
                    <div className="tr-scroll">
                      <table className="tr-table">
                        <thead>
                          <tr>
                            <th>銘柄</th>
                            <th>日足の動き(値幅の倍)</th>
                            <th>日足</th>
                            <th>日足の場所</th>
                            <th>4時間足の動き</th>
                            <th>4時間足</th>
                          </tr>
                        </thead>
                        <tbody>
                          {board.data.symbols.map((b) => (
                            <tr key={b.sym}>
                              <td>{b.sym}</td>
                              <td>{b.d1?.move ?? "—"}</td>
                              <td>{b.d1?.side ?? "—"}</td>
                              <td>{b.d1?.pos !== null && b.d1?.pos !== undefined ? `${b.d1.pos}%` : "—"}</td>
                              <td>{b.h4?.move ?? "—"}</td>
                              <td>{b.h4?.side ?? "—"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
            </section>

            {s && s.alerts.length > 0 && (
              <section className="tr-card" aria-label="知らせ">
                <h2 className="tr-h2">知らせ(新しい5件)</h2>
                <ul className="tr-alerts">
                  {s.alerts.map((x, i) => (
                    <li key={i}>
                      <span>{jstShort(x.at)}</span> {x.text}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </div>
    </>
  );
}

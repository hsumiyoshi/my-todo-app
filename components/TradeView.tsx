"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import AttentionBell from "./AttentionBell";
import TradeChart, { type Floor } from "./TradeChart";
import { agoLabel, holdLabel, jstShort, money, orderLabel, priceText, reasonLabel, sideLabel, signed, tradeStats } from "./tradeFormat";
import type { BoardSymbol, EquityPoint, MarketNotes, Review, Trade, TradeSummary } from "@/lib/trade/model";

/**
 * トレードの記録と振り返り(#892)。二人三脚のサーバーを、ページを開くたびに読んで出す(このアプリのデータベースには残さない)。
 * 上から: 口座と損の線までの残り → 有効証拠金の推移 → 持っている物・置いてある注文 → 売買の記録と AI の見解 → 週のまとめ →
 * 相場の様子(会議の情報) → 盤面の数字(押した時だけ読む) → 知らせ。
 * 買う・売るの案や合図は出さない(サーバーの決まり AD-11)。口座の番号は末尾3桁だけ
 *
 * 軽くする工夫(#1072):
 * - 区画ごとに読み、届いた区画から出す。区画ごとに「読み直す」がある(#1176)
 * - 口座を先に読み、それから残りの3つを同時に読む(#1176)。二人三脚のサーバーは使わない間は休んでいて、
 *   起きるまで10〜40秒かかる。前は4つを同時に読みに行き、起きる前に10秒で諦めた区画が「答えませんでした」になった
 * - 休んでいたサーバーが起きる途中で読めなかった区画は、少し待って1回だけ自動で読み直す(#1176)
 * - つないでいるかは、ページを組み立てるサーバーが渡す(画面から聞きに行く1往復を省く)
 * - 売買の行は、押した行と閉じる行だけを描き直す(行が数百あっても、押すたびに全部を描き直さない)
 */

/** retryIn: サーバーを読む回数の上限で、自動で読み直すまでの秒数(#1100) */
type Part<T> = { data: T | null; at: number | null; stale: boolean; error: string; retryIn?: number; waking?: boolean };
const EMPTY = { data: null, at: null, stale: false, error: "" };
/** 上限に当たった区画を、自動で読み直す回数(#1100) */
export const AUTO_RETRIES = 2;
/** 休んでいたサーバーが起きる途中で読めなかった時、読み直すまでの待ち(#1176) */
const WAKE_RETRY_MS = 3000;

async function readPart<T>(part: string, query = ""): Promise<Part<T> & { retryAfter?: number; wakingFail?: boolean }> {
  const res = await fetch(`/api/trade/${part}${query}`).catch(() => null);
  const body = (await res?.json().catch(() => null)) as { data?: T; at?: number; stale?: boolean; error?: string; retryAfter?: number; waking?: boolean } | null;
  if (!res?.ok || !body || body.data === undefined)
    return {
      ...EMPTY,
      error: body?.error ?? "読めませんでした。電波を確かめてください",
      retryAfter: typeof body?.retryAfter === "number" ? body.retryAfter : undefined,
      wakingFail: body?.waking === true,
    };
  return { data: body.data, at: body.at ?? null, stale: !!body.stale, error: "" };
}

const tone = (pct: number | null | undefined, warn: number | null | undefined) =>
  typeof pct === "number" && typeof warn === "number" && pct <= warn ? " warn" : "";

function Stale({ p, loading = false, onRetry }: { p: Part<unknown>; loading?: boolean; onRetry?: () => void }) {
  if (p.retryIn) return <p className="tr-note tr-retry">サーバーを読む回数が上限です(1分に6回まで)。{p.retryIn}秒ほどで、自動で読み直します</p>;
  if (p.waking) return <p className="tr-note tr-retry">サーバーが休んでいたので、起きるのを待って読み直しています…</p>;
  if (loading && !p.data) return <p className="tr-note">読んでいます…(サーバーが休んでいた時は、起きるまで30秒ほどかかります)</p>;
  if (p.error)
    return (
      <p className="tr-error">
        {p.error}
        {/* 区画ごとに読み直せる(#1176。前はページの上の「読み直す」で全部を読み直すだけだった) */}
        {onRetry && !loading && (
          <button type="button" className="link-btn tr-part-retry" onClick={onRetry}>
            この区画を読み直す
          </button>
        )}
      </p>
    );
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

/** 売買の1行。押した行と閉じる行だけを描き直すよう、行ごとに覚える */
const TradeRow = memo(function TradeRow({ t, open, onToggle }: { t: Trade; open: boolean; onToggle: (id: string) => void }) {
  return (
    <li className={`tr-trade${t.closed ? "" : " open"}`}>
      <button type="button" className="tr-trade-head" onClick={() => onToggle(t.positionId)} aria-expanded={open}>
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
      {open && (t.review ? <ReviewBox r={t.review} /> : <p className="tr-note">この売買の AI の見解は、まだありません</p>)}
    </li>
  );
});

export default function TradeView({ connected }: { connected: boolean }) {
  const [summary, setSummary] = useState<Part<TradeSummary>>(EMPTY);
  const [equity, setEquity] = useState<Part<EquityPoint[]>>(EMPTY);
  const [trades, setTrades] = useState<Part<{ trades: Trade[]; weeks: Review[] }>>(EMPTY);
  const [notes, setNotes] = useState<Part<MarketNotes>>(EMPTY);
  const [board, setBoard] = useState<Part<{ today: string | null; symbols: BoardSymbol[] }> | null>(null);
  /** まだ返事を待っている区画の名前。空になるまで「読み直す」を押せない */
  const [waiting, setWaiting] = useState<string[]>([]);
  const loading = waiting.length > 0;
  const [openTrade, setOpenTrade] = useState<string | null>(null);
  const toggleTrade = useCallback((id: string) => setOpenTrade((cur) => (cur === id ? null : id)), []);

  // 自動の読み直しの時計。ページを離れたら止める
  const timers = useRef<number[]>([]);
  useEffect(() => () => timers.current.forEach((t) => window.clearTimeout(t)), []);

  /**
   * 1つの区画を読む。読み終えたら(読めなくても)解ける。
   * 上限に当たった区画は、空きが出る頃に自動で読み直す(#1100)。休んでいたサーバーが起きる途中で読めなかった区画は、
   * 少し待って1回だけ読み直す(#1176)
   */
  const run = useCallback(
    <T,>(name: string, query: string, set: React.Dispatch<React.SetStateAction<Part<T>>>, attempt = 0, woke = false): Promise<void> =>
      new Promise((resolve) => {
        if (attempt === 0) setWaiting((w) => (w.includes(name) ? w : [...w, name]));
        void readPart<T>(name, query).then(({ retryAfter, wakingFail, ...p }) => {
          if (retryAfter && attempt < AUTO_RETRIES) {
            set((prev) => ({ ...prev, error: "", retryIn: retryAfter, waking: false }));
            timers.current.push(window.setTimeout(() => void run(name, query, set, attempt + 1, woke).then(resolve), retryAfter * 1000 + 500));
            return;
          }
          if (wakingFail && !woke) {
            set((prev) => ({ ...prev, error: "", retryIn: undefined, waking: true }));
            timers.current.push(window.setTimeout(() => void run(name, query, set, attempt + 1, true).then(resolve), WAKE_RETRY_MS));
            return;
          }
          set((prev) => (p.error && prev.data ? { ...prev, error: p.error, retryIn: undefined, waking: false } : p));
          setWaiting((w) => w.filter((x) => x !== name));
          resolve();
        });
      }),
    []
  );
  const readSection = useCallback(
    (name: "summary" | "equity" | "trades" | "notes"): Promise<void> => {
      if (name === "summary") return run<TradeSummary>("summary", "", setSummary);
      if (name === "equity") return run<EquityPoint[]>("equity", "?days=30", setEquity);
      if (name === "trades") return run<{ trades: Trade[]; weeks: Review[] }>("trades", "", setTrades);
      return run<MarketNotes>("notes", "", setNotes);
    },
    [run]
  );

  const load = useCallback(() => {
    if (!connected) return;
    // 届いた区画から出す。読み直しの時は、新しい物が届くまで前の物を出したままにする。
    // 読めなかった時も、前に出していた物は消さない(#1100)
    // サーバーを読む回数の上限に当たった区画は、空きが出る頃に自動で読み直す(#1100。前は「1分ほど待って読み直して」と出すだけだった)
    // 口座を先に読み、サーバーを起こしてから、残りの3つを同時に読む(#1176)。待っている印は、はじめに4つとも付ける
    setWaiting(["summary", "equity", "trades", "notes"]);
    void readSection("summary").then(() => {
      void readSection("equity");
      void readSection("trades");
      void readSection("notes");
    });
  }, [connected, readSection]);
  useEffect(() => {
    load();
  }, [load]);
  const loadBoard = async () => setBoard(await readPart("board"));

  const s = summary.data;
  const a = s?.account ?? null;
  const l = s?.lines ?? { set: false };
  const stats = useMemo(() => (trades.data ? tradeStats(trades.data.trades) : null), [trades.data]);
  const maxLossFloor = l.maxLossFloor;
  const dailyFloor = l.dailyFloor;
  const target = l.target;
  const floors = useMemo<Floor[]>(
    () => [
      { label: "全体の損の線", value: maxLossFloor, tone: "danger" },
      { label: "1日の損の線", value: dailyFloor, tone: "warn" },
      { label: "目標", value: target || null, tone: "good" },
    ],
    [maxLossFloor, dailyFloor, target]
  );

  return (
    <>
      <div className="page-header">
        <h1 className="view-title">トレード</h1>
        <div className="header-tools">
          {connected && (
            <button type="button" className="btn small" onClick={load} disabled={loading}>
              {loading ? "読んでいます…" : "読み直す"}
            </button>
          )}
          <AttentionBell />
        </div>
      </div>
      <div className="tr-wrap">
        <p className="tr-lead">二人三脚のサーバーを、開くたびに読んでいます。このアプリには残しません。売買の案や合図は出しません。</p>
        {!connected ? (
          <Setup />
        ) : (
          <>
            <section className="tr-card" aria-label="口座">
              <h2 className="tr-h2">
                口座 {a?.login ?? ""}
                {summary.at && <span className="tr-at">{jstShort(new Date(summary.at).toISOString())} に読んだ</span>}
              </h2>
              <Stale p={summary} loading={waiting.includes("summary")} onRetry={() => void readSection("summary")} />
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
              <Stale p={equity} loading={waiting.includes("equity")} onRetry={() => void readSection("equity")} />
              {equity.data && <TradeChart points={equity.data} floors={floors} />}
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
              <Stale p={trades} loading={waiting.includes("trades")} onRetry={() => void readSection("trades")} />
              {stats && (
                <p className="tr-meta">
                  閉じた売買 {stats.count}回(勝ち {stats.wins}・負け {stats.losses})・合計 <b className={stats.total < 0 ? "neg" : stats.total > 0 ? "pos" : ""}>{signed(stats.total)}</b>
                  {stats.open > 0 && `・持っている物 ${stats.open}`}
                </p>
              )}
              {trades.data && trades.data.trades.length === 0 && <p className="tr-empty">この90日の売買はありません</p>}
              <ul className="tr-trades">
                {trades.data?.trades.map((t) => (
                  <TradeRow key={t.positionId} t={t} open={openTrade === t.positionId} onToggle={toggleTrade} />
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
              <Stale p={notes} loading={waiting.includes("notes")} onRetry={() => void readSection("notes")} />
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

"use client";

import React from "react";
import { TIER_LABELS, type TurnReason, type TurnTier } from "@/lib/turnRank";

/** 一覧の1行。no と tier は、あなたの番の時だけ入る(探した結果には、番でないタスクも出る) */
export interface TurnRow {
  id: string;
  seq: number | null;
  title: string;
  no: number | null;
  tier: TurnTier | null;
  reasons: TurnReason[];
  /** 番でないタスクの今の様子(「🔒 前提待ち」など)と担当 */
  state: string;
  who: string;
}

/** スマホで、畳んでいる時に出す行の数 */
export const TURNS_FOLDED = 5;
/** 探した結果を出す数の上限 */
export const HITS_MAX = 100;

/**
 * 依存図の横の一覧(#637)。あなたの番のタスクを、やる順に並べる。上の欄に語を入れると、図の中のタスクを探せる。
 * 行を押すと詳細を開き、◎ を押すと図の中のカードの場所へ動く
 */
export default function DepsTurns({
  rows,
  query,
  onQuery,
  searching,
  foldable,
  folded,
  onFold,
  onOpen,
  onLocate,
}: {
  rows: TurnRow[];
  query: string;
  onQuery: (q: string) => void;
  /** 語が入っていて、rows が探した結果の時 */
  searching: boolean;
  /** 畳める画面か(スマホ)。畳むと先頭の数行だけを出す。探している時は畳まない */
  foldable: boolean;
  folded: boolean;
  onFold: (folded: boolean) => void;
  onOpen: (id: string) => void;
  onLocate: (id: string) => void;
}) {
  const shown = searching ? rows.slice(0, HITS_MAX) : foldable && folded ? rows.slice(0, TURNS_FOLDED) : rows;
  const rest = rows.length - shown.length;
  return (
    <aside className="deps-turns" aria-label="あなたの番の一覧">
      <div className="deps-search">
        <input
          type="search"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          placeholder="探す(題名・#番号・計画名)"
          aria-label="図の中のタスクを探す"
          enterKeyHint="search"
        />
        {query !== "" && (
          <button type="button" className="deps-search-clear" onClick={() => onQuery("")} aria-label="探す語を消す">
            ×
          </button>
        )}
      </div>
      <h2 className="deps-turns-title">
        {searching ? (
          <>探した結果 {rows.length}件</>
        ) : (
          <>
            あなたの番 {rows.length}件<span className="deps-turns-note">やる順</span>
          </>
        )}
      </h2>
      {rows.length === 0 ? (
        <p className="deps-turns-empty">{searching ? "当たるタスクがありません。" : "あなたの番のタスクはありません。"}</p>
      ) : (
        <ol className="deps-turns-list">
          {shown.map((r, i) => {
            // 段が変わる所に、段の見出しを挟む(探した結果には挟まない)
            const head = !searching && r.tier && r.tier !== shown[i - 1]?.tier ? r.tier : null;
            return (
              <React.Fragment key={r.id}>
                {head && (
                  <li className={`deps-tier ${head}`}>
                    {TIER_LABELS[head]} {rows.filter((x) => x.tier === head).length}件
                  </li>
                )}
                <li className={`deps-turn-row ${r.tier ?? "other"}`} data-turn-id={r.id}>
                  <button type="button" className="deps-turn" onClick={() => onOpen(r.id)} title={r.title}>
                    <span className="deps-turn-no" aria-hidden={r.no === null}>
                      {r.no ?? "–"}
                    </span>
                    <span className="deps-turn-main">
                      <span className="deps-turn-title">
                        {r.seq !== null && <span className="task-id">#{r.seq}</span>} {r.title}
                      </span>
                      <span className="deps-turn-why">
                        {r.no === null && <span className="deps-why plain">{[r.state, r.who].filter(Boolean).join(" · ")}</span>}
                        {r.reasons.map((x) => (
                          <span key={x.text} className={`deps-why ${x.tone}`}>
                            {x.text}
                          </span>
                        ))}
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    className="deps-turn-locate"
                    onClick={() => onLocate(r.id)}
                    aria-label={`#${r.seq ?? ""} を図の中で見る`}
                    title="図の中の場所へ動く"
                  >
                    ◎
                  </button>
                </li>
              </React.Fragment>
            );
          })}
        </ol>
      )}
      {rest > 0 &&
        (searching ? (
          <p className="deps-turns-empty">ほか {rest}件。語を足して絞ってください。</p>
        ) : (
          <button type="button" className="deps-turns-more" onClick={() => onFold(false)}>
            残り {rest}件を出す
          </button>
        ))}
      {!searching && foldable && !folded && rows.length > TURNS_FOLDED && (
        <button type="button" className="deps-turns-more" onClick={() => onFold(true)}>
          先頭の {TURNS_FOLDED}件だけにする
        </button>
      )}
    </aside>
  );
}

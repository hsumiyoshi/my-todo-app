"use client";

import React, { createContext, useContext, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * 報告と質問への返事を、全文を読む所の下の端に留めて置く(#1632・#1758)。長い報告を読んだ後、返す所まで送り直していた。
 *
 * 報告と質問の全文と返事は、開いた所で置き場が変わる(#1758。左の上に全文を出すと、説明が下へ押し出された)。
 * - side: 2列の窓(PC)。右のコメントの欄の一番新しい所に全文、その欄の下の端に返事
 * - sheet: 1列の窓(スマホ・細い窓)。下からせり上がる面に全文、その面の下の端に返事(components/AskSheet.tsx)
 * - flow: 窓でない所(タスクのページ・一覧の展開・作業モード)。コメントの欄の一番新しい所に、流れのまま出す
 *
 * 返事の中身は1つだけ作り、置き場だけを替える(2か所に作ると、選んだ物や書きかけが2つに分かれる)
 */
export type AskPlace = "side" | "sheet" | "flow";

/** タスクの窓(TaskModal)が渡す。root は、窓の外・送る枠の中に作った、重ねる面の置き場 */
export interface AskRoot {
  root: HTMLElement | null;
  /** 番号から開いた先から「戻る」で帰った時の、面で読んでいた所。面を開いて始める */
  startAt?: number;
  /** 面で読んでいる所を窓に控える。null は、面を閉じた */
  note?: (y: number | null) => void;
}
export const AskRootContext = createContext<AskRoot | null>(null);
/** 返事を留める所。無い間(置き場を作っている最中)は、まだ何も出さない */
export const DockRootContext = createContext<HTMLElement | null>(null);

/** 2列の窓の形(app/globals.css の2列のモーダルと同じ条件) */
const TWO_COLUMNS = "(min-width: 1180px) and (pointer: fine)";

function subscribeColumns(update: () => void): () => void {
  const m = window.matchMedia(TWO_COLUMNS);
  m.addEventListener("change", update);
  return () => m.removeEventListener("change", update);
}

/** 報告と質問を、どこに出すか */
export function useAskPlace(): AskPlace {
  const modal = useContext(AskRootContext);
  const two = useSyncExternalStore(
    subscribeColumns,
    () => window.matchMedia(TWO_COLUMNS).matches,
    () => false
  );
  if (!modal) return "flow";
  return two ? "side" : "sheet";
}

export interface DockState {
  /** 畳んでいる(よく押す物だけを1行に出す) */
  closed: boolean;
  /** 開く(書く欄を出す時など) */
  expand: () => void;
}

/** 開いた返事の欄が、全文を隠しすぎない高さか(窓の高さとの比)。PC の右の欄は、上にコメントを書く欄もあるので低くする */
const OPEN_MAX = { side: 0.4, sheet: 0.5, flow: 1 };

export default function ReplyDock({
  openLabel,
  title,
  named = false,
  start,
  fold = true,
  sizeKey,
  children,
}: {
  openLabel: string;
  /** PC の右の欄で、何への返事かを添える見出し。全文を送っても、答え待ちだと分かる */
  title: string;
  /** スマホの面でも、見出しを出す(質問が2件以上ある時。どの質問への答えかが分かるように) */
  named?: boolean;
  /** スマホの面を開いた時の、初めの形。PC の右の欄は、いつも開いて始める */
  start: "open" | "closed";
  /** 畳めるか。短いボタンだけの返事は、PC では1行に並べ、畳むボタンを出さない */
  fold?: boolean;
  /** 中身の数が替わったら、開いたままで収まるかを測り直す */
  sizeKey: string | number;
  children: (s: DockState) => ReactNode;
}) {
  const place = useAskPlace();
  const root = useContext(DockRootContext);
  const [open, setOpen] = useState(start === "open" || place === "side");
  const body = useRef<HTMLDivElement>(null);
  const pinned = place !== "flow";
  // 開いて始めた欄が高すぎる時は、畳んで始める(決める事がいくつもある報告など。全文を読む所を残す)
  useLayoutEffect(() => {
    const el = body.current;
    if (el && el.scrollHeight > window.innerHeight * OPEN_MAX[place]) setOpen(false);
  }, [root, sizeKey, place]);

  const closed = pinned && !open;
  const inside = children({ closed, expand: () => setOpen(true) });
  if (!pinned) return <>{inside}</>;
  if (!root) return null;
  const side = place === "side";
  const toggle = (fold || !side) && (
    <button type="button" className={`reply-dock-toggle ${side && open ? "link-btn" : ""}`} aria-expanded={open} onClick={() => setOpen(!open)}>
      {open ? "たたむ ▾" : `${openLabel} ▴`}
    </button>
  );
  return createPortal(
    <div className={`reply-dock ${open ? "open" : "closed"}${side ? " side" : ""}`} role="region" aria-label="返事">
      {(side || (named && open)) && (
        <div className="reply-dock-head">
          <span className="reply-dock-title">{title}</span>
          {side && (
            <button type="button" className="link-btn" onClick={() => root.parentElement?.querySelector(".activity-scroll")?.scrollTo({ top: 0, behavior: "smooth" })}>
              全文の頭へ
            </button>
          )}
          {side && open && toggle}
        </div>
      )}
      <div className="reply-dock-row">
        <div className="reply-dock-body" ref={body}>
          {inside}
        </div>
        {!(side && open) && toggle}
      </div>
    </div>,
    root
  );
}

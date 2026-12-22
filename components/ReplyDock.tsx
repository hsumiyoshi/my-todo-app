"use client";

import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { KeyboardInset } from "./useKeyboardInset";

/**
 * 報告と質問への返事を、スマホの窓の下に浮かせて置く(#1632)。長い報告を読んだ後、返す所まで送り直していた。
 *
 * - 浮かせるのは、スマホのタスクの窓(モーダル)だけ。PC・ページ・一覧の展開では、これまでどおり流れの中に出す
 * - 初めは畳んでおき、よく押す物だけを1行に出す。開くと、選択肢と書く欄が全部出る
 * - 中身は1つだけ作り、置き場だけを替える(流れの中と下の両方に作ると、選んだ物や書きかけが2つに分かれる)
 */

/** 浮かせる置き場。窓(TaskModal)が、窓の中の一番外側に作って渡す。無い所では流れの中に出す */
export const ReplyDockContext = createContext<HTMLElement | null>(null);

/** スマホの窓の形(app/globals.css の1列のシートと同じ条件) */
const PHONE = "(max-width: 700px), (pointer: coarse) and (max-height: 500px)";

function subscribePhone(update: () => void): () => void {
  const m = window.matchMedia(PHONE);
  m.addEventListener("change", update);
  return () => m.removeEventListener("change", update);
}

/** スマホの窓で、返事を下に浮かせているか。報告の枠は、この時だけ初めから全文を出す(#1639) */
export function useReplyFloating(): boolean {
  const root = useContext(ReplyDockContext);
  const phone = useSyncExternalStore(
    subscribePhone,
    () => window.matchMedia(PHONE).matches,
    () => false
  );
  return !!root && phone;
}

export interface DockState {
  /** 下に浮かせて、畳んでいる(よく押す物だけを出す) */
  closed: boolean;
  /** 開く(書く欄を出す時など) */
  expand: () => void;
}

export default function ReplyDock({ openLabel, note, children }: { openLabel: string; note: string; children: (s: DockState) => ReactNode }) {
  const root = useContext(ReplyDockContext);
  const floating = useReplyFloating();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  // 窓の終わりが下の欄に隠れないよう、欄の高さだけ窓の下を空ける
  useEffect(() => {
    const el = ref.current;
    const overlay = root?.parentElement;
    if (!floating || !el || !overlay) return;
    const ro = new ResizeObserver(() => overlay.style.setProperty("--dock-h", `${Math.round(el.getBoundingClientRect().height)}px`));
    ro.observe(el);
    return () => {
      ro.disconnect();
      overlay.style.removeProperty("--dock-h");
    };
  }, [floating, root]);

  const closed = floating && !open;
  const body = children({ closed, expand: () => setOpen(true) });
  if (!floating || !root) return <>{body}</>;
  return (
    <>
      <p className="reply-dock-note">{note}</p>
      {createPortal(
        <div ref={ref} className={`reply-dock ${open ? "open" : "closed"}`} role="region" aria-label="返事">
          <KeyboardInset />
          <div className="reply-dock-body">{body}</div>
          <button type="button" className="reply-dock-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "たたむ ▾" : `${openLabel} ▴`}
          </button>
        </div>,
        root
      )}
    </>
  );
}

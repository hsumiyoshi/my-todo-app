"use client";

import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AskRootContext, DockRootContext } from "./ReplyDock";
import { guardLastTap } from "./tapGuard";
import { isTopLayer, popLayer, pushLayer } from "./taskActions";
import { KeyboardInset } from "./useKeyboardInset";
import { seekScroll } from "./seekScroll";
import { useSwipeToClose } from "./useSwipeToClose";

/**
 * スマホ(1列の窓)で、AI の報告と質問の全文を、下からせり上がる面に出す(#1758)。
 * 前は窓の一番上に全文を出していたので、長い質問が説明を下へ押し出した。
 *
 * - 閉じている間は、窓の下の端に「報告を読む」「質問に答える」のボタンだけを出す。開いた時は説明が見える
 * - 面は、窓の上の帯(題名・前へ/次へ・×)のすぐ下までにする。面を開いたまま、次のタスクへ移れる
 * - 閉じても中身は外さない。書きかけの返事と、選びかけの物が残る。後ろの窓は、読んでいた所のまま
 */
export default function AskSheet({ label, name, startOpen, children }: { label: string; name: string; startOpen: boolean; children: ReactNode }) {
  const { root = null, startAt, note } = useContext(AskRootContext) ?? {};
  const [open, setOpen] = useState(startOpen || startAt !== undefined);
  const [dock, setDock] = useState<HTMLElement | null>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLButtonElement>(null);

  // 窓の幅と、上の帯の下の端に合わせる(細い PC の窓では、窓が画面の真ん中に細く出る)
  const place = useCallback(() => {
    const overlay = root?.parentElement;
    const panel = overlay?.querySelector<HTMLElement>(".task-modal");
    if (!overlay || !panel) return;
    root.style.setProperty("--ask-left", `${panel.offsetLeft}px`);
    root.style.setProperty("--ask-width", `${panel.offsetWidth}px`);
    const bottoms = [...panel.querySelectorAll(".modal-close, .modal-nav .btn")].map((el) => el.getBoundingClientRect().bottom);
    if (bottoms.length) root.style.setProperty("--ask-top", `${Math.round(Math.max(0, ...bottoms) + 6)}px`);
  }, [root]);
  useLayoutEffect(() => {
    const overlay = root?.parentElement;
    const panel = overlay?.querySelector(".task-modal");
    if (!overlay || !panel) return;
    place();
    const ro = new ResizeObserver(place);
    ro.observe(panel);
    window.addEventListener("resize", place);
    // 次のタスクへ移った時は、窓が先頭へ戻り、帯の場所が動く
    overlay.addEventListener("scroll", place, { passive: true });
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", place);
      overlay.removeEventListener("scroll", place);
    };
  }, [root, place]);

  // 窓の終わりが下のボタンに隠れないよう、ボタンの高さだけ窓の下を空ける
  useEffect(() => {
    const overlay = root?.parentElement;
    const el = bar.current;
    if (!overlay || !el) return;
    overlay.style.setProperty("--dock-h", `${Math.round(el.getBoundingClientRect().height)}px`);
    return () => {
      overlay.style.removeProperty("--dock-h");
    };
  }, [root]);

  const show = (on: boolean) => {
    if (on) place();
    // 開くと「完了にする」が、閉じると説明が、押した指の下に来る。続けての押下は捨てる
    guardLastTap();
    if (!on) note?.(null);
    setOpen(on);
  };
  const close = useRef(() => {});
  close.current = () => show(false);
  useSwipeToClose({ panel: sheet, scroller: body, onSlidAway: () => close.current() }, dock);

  // 開いている間は、後ろの窓を止める。Escape は、窓より先にこの面を閉じる
  useEffect(() => {
    const overlay = root?.parentElement;
    if (!open || !overlay) return;
    const main = overlay.querySelector<HTMLElement>(".detail-cols");
    main?.setAttribute("inert", "");
    overlay.classList.add("ask-open");
    const layer = pushLayer();
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as Element | null)?.closest?.(".ai-chat")) return;
      if (e.key === "Escape" && !e.isComposing && e.keyCode !== 229 && isTopLayer(layer)) close.current();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      main?.removeAttribute("inert");
      overlay.classList.remove("ask-open");
      window.removeEventListener("keydown", onKey);
      popLayer(layer);
    };
  }, [open, root]);

  // 読んでいる所を窓に控える。文の中の番号から別のタスクを開いても、「戻る」で同じ所から読める
  useEffect(() => {
    const el = body.current;
    if (!root || !el || !open) return;
    const keep = () => note?.(el.scrollTop);
    keep();
    el.addEventListener("scroll", keep, { passive: true });
    return () => el.removeEventListener("scroll", keep);
  }, [root, open, note]);
  const from = useRef(startAt);
  useEffect(() => (root && from.current ? seekScroll(() => body.current, from.current) : undefined), [root]);

  // 開いたら面へ、閉じたら開いたボタンへ、読み上げとキーの場所を移す。払って閉じた時の動きの跡も消す
  const was = useRef(open);
  useEffect(() => {
    if (was.current === open) return;
    was.current = open;
    if (sheet.current) sheet.current.style.transform = sheet.current.style.transition = "";
    (open ? head : opener).current?.focus({ preventScroll: true });
  }, [open]);

  if (!root) return null;
  return createPortal(
    <>
      <div className="ask-bar" ref={bar} hidden={open}>
        <button type="button" className="ask-bar-open" ref={opener} aria-expanded={open} onClick={() => show(true)}>
          {label}
        </button>
      </div>
      <div className={`ask-sheet ${open ? "open" : ""}`} ref={sheet} role="dialog" aria-label={name} inert={!open}>
        <KeyboardInset />
        <div className="ask-sheet-head">
          <span className="ask-sheet-grip" aria-hidden="true" />
          <button type="button" className="ask-sheet-close" ref={head} onClick={() => show(false)}>
            説明に戻る ▾
          </button>
        </div>
        <div className="ask-sheet-body" ref={body}>
          <DockRootContext.Provider value={dock}>{children}</DockRootContext.Provider>
        </div>
        <div className="ask-sheet-dock" ref={setDock} />
      </div>
    </>,
    root
  );
}

"use client";

import { useEffect } from "react";

/**
 * iOS でキーボードを閉じた後、画面下に固定した＋とメニューのボタンが、キーボードの高さのまま上に残ることがある。
 * 下には空白の帯が残る。WebKit が表示領域(visualViewport)を元に戻さない不具合(iOS 26 で報告が多い)。
 * 対策は2つ:
 * - キーボードを閉じたら、画面の高さを測り直させる(100dvh の印を出し入れし、1px だけ送って戻す)
 * - それでも表示領域がずれていれば、ずれた分だけボタンを下へ送る(--vv-shift。globals.css)
 */

const EDITABLE = "input, textarea, select, [contenteditable='true']";

/** ボタンを下へ送る量(px)。表示領域の下端が、固定の基準(レイアウトの表示領域)の下端より下にある分。キーボード表示中(上にある時)は送らない */
export function vvShift(innerHeight: number, vvHeight: number, vvOffsetTop: number): number {
  return Math.max(0, Math.round(vvOffsetTop + vvHeight - innerHeight));
}

function editableFocused(): boolean {
  const el = document.activeElement;
  return !!el && el instanceof HTMLElement && el.matches(EDITABLE);
}

export default function ViewportHeal() {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const root = document.documentElement;
    // 画面の高さの印。出し入れすると、WebKit が 100dvh を測り直す
    const probe = document.createElement("div");
    probe.setAttribute("aria-hidden", "true");
    probe.style.cssText = "position:absolute;top:0;left:0;width:1px;height:100dvh;visibility:hidden;pointer-events:none";
    document.body.appendChild(probe);

    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const shift = vvShift(window.innerHeight, vv.height, vv.offsetTop);
        root.style.setProperty("--vv-shift", `${shift}px`);
      });
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const heal = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (editableFocused()) return; // 次の欄へ移っただけ(キーボードは出たまま)
        probe.style.display = "none";
        void probe.offsetHeight;
        probe.style.display = "";
        void probe.offsetHeight;
        // 1px だけ送って戻すと、表示領域のずれが直る(上端にいる時は下へ送って戻す)
        const dir = window.scrollY > 0 ? -1 : 1;
        window.scrollBy({ top: dir, behavior: "instant" });
        window.scrollBy({ top: -dir, behavior: "instant" });
        update();
      }, 150);
    };
    let lastHeight = vv.height;
    const onResize = () => {
      // 表示領域が大きく広がった = キーボードが閉じた(送った後に欄が消えると、focusout が来ないことがある)
      if (vv.height - lastHeight > 80) heal();
      lastHeight = vv.height;
      update();
    };
    const onFocusOut = (e: FocusEvent) => {
      if (e.target instanceof HTMLElement && e.target.matches(EDITABLE)) heal();
    };
    update();
    vv.addEventListener("resize", onResize);
    vv.addEventListener("scroll", update);
    window.addEventListener("scroll", update, { passive: true });
    document.addEventListener("focusout", onFocusOut);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      vv.removeEventListener("resize", onResize);
      vv.removeEventListener("scroll", update);
      window.removeEventListener("scroll", update);
      document.removeEventListener("focusout", onFocusOut);
      probe.remove();
      root.style.removeProperty("--vv-shift");
    };
  }, []);
  return null;
}

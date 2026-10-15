"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";

/**
 * iOS でキーボードを閉じた後、画面下に固定した＋・カメラ・メニューのボタンが、キーボードの高さのまま上に残ることがある。
 * WebKit が表示領域を元に戻さない不具合(iOS 26 で報告が多い)。現れ方が2つある。
 * - 表示領域(visualViewport)だけがずれたまま残る。ずれは visualViewport で測れる(#240)
 * - ホーム画面アプリで、innerHeight・visualViewport・100dvh が揃って低いまま残る。揃っているので、測ってもずれが0に見えた(#244)
 * 後者は、それまでに見た一番高い innerHeight を覚えておき、それより低いままなら「戻っていない」とみなす。
 * 対策:
 * - キーボードを閉じた時・画面を移った時・アプリに戻った時に、一番外側の箱(.app)を出し入れして測り直させる
 * - それでも戻らなければ、低いままの分だけボタンを下へ送る(--vv-shift。globals.css)
 */

const EDITABLE = "input, textarea, select, [contenteditable='true']";
/** これより小さい差は、測り方の揺れとみなす(ホーム画面アプリにはツールバーの出し入れが無い) */
export const STUCK_MARGIN = 40;

/** ボタンを下へ送る量(px)。表示領域の下端が、固定の基準(レイアウトの表示領域)の下端より下にある分。キーボード表示中(上にある時)は送らない */
export function vvShift(innerHeight: number, vvHeight: number, vvOffsetTop: number): number {
  return Math.max(0, Math.round(vvOffsetTop + vvHeight - innerHeight));
}

/** 画面の高さが、それまでに見た一番高い値より低いまま残った分(px)。揺れ(STUCK_MARGIN 未満)は0 */
export function stuckShift(innerHeight: number, maxHeight: number): number {
  const gap = Math.round(maxHeight - innerHeight);
  return gap >= STUCK_MARGIN ? gap : 0;
}

function editableFocused(): boolean {
  const el = document.activeElement;
  return !!el && el instanceof HTMLElement && el.matches(EDITABLE);
}

/** ホーム画面アプリとして開いているか。Safari ではツールバーの出し入れで高さが変わるので、低いままの判定をしない */
function isStandalone(): boolean {
  return window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export default function ViewportHeal() {
  const pathname = usePathname();
  const scheduleRef = useRef<() => void>(() => {});

  useEffect(() => {
    const vv = window.visualViewport;
    const root = document.documentElement;
    const standalone = isStandalone();
    // 縦と横で別に覚える
    const maxH: Record<string, number> = {};
    const key = () => (window.innerWidth > window.innerHeight ? "landscape" : "portrait");
    const remember = () => {
      if (editableFocused()) return; // キーボード表示中の高さは覚えない
      const k = key();
      maxH[k] = Math.max(maxH[k] ?? 0, window.innerHeight);
    };
    const stuck = () => (standalone && !editableFocused() ? stuckShift(window.innerHeight, maxH[key()] ?? 0) : 0);

    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const shift = Math.max(vv ? vvShift(window.innerHeight, vv.height, vv.offsetTop) : 0, stuck());
        root.style.setProperty("--vv-shift", `${shift}px`);
      });
    };
    const heal = () => {
      if (editableFocused()) return; // 次の欄へ移っただけ(キーボードは出たまま)
      if (stuck() > 0) {
        // 一番外側の箱を出し入れして、WebKit に表示領域を測り直させる(スクロールの位置は戻す)
        const app = document.querySelector<HTMLElement>(".app");
        const y = window.scrollY;
        if (app) {
          app.style.display = "none";
          void app.offsetHeight;
          app.style.display = "";
          void app.offsetHeight;
        }
        window.scrollTo({ top: y, behavior: "instant" });
      }
      // 1px だけ送って戻すと、表示領域のずれが直ることがある(上端にいる時は下へ送って戻す)
      const dir = window.scrollY > 0 ? -1 : 1;
      window.scrollBy({ top: dir, behavior: "instant" });
      window.scrollBy({ top: -dir, behavior: "instant" });
      remember();
      update();
    };
    // キーボードが閉じ切るまで待ってから直す(閉じる動きの途中で測ると、まだ低い)
    let timers: number[] = [];
    const schedule = () => {
      timers.forEach((t) => clearTimeout(t));
      timers = [300, 1000].map((ms) => window.setTimeout(heal, ms));
    };
    scheduleRef.current = schedule;

    let lastHeight = vv?.height ?? window.innerHeight;
    const onResize = () => {
      const h = vv?.height ?? window.innerHeight;
      // 表示領域が大きく広がった = キーボードが閉じた(送った後に欄が消えると、focusout が来ないことがある)
      if (h - lastHeight > 80) schedule();
      lastHeight = h;
      remember();
      update();
    };
    const onFocusOut = (e: FocusEvent) => {
      if (e.target instanceof HTMLElement && e.target.matches(EDITABLE)) schedule();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") schedule();
    };
    remember();
    update();
    vv?.addEventListener("resize", onResize);
    vv?.addEventListener("scroll", update);
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", update, { passive: true });
    document.addEventListener("focusout", onFocusOut);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelAnimationFrame(frame);
      timers.forEach((t) => clearTimeout(t));
      scheduleRef.current = () => {};
      vv?.removeEventListener("resize", onResize);
      vv?.removeEventListener("scroll", update);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", update);
      document.removeEventListener("focusout", onFocusOut);
      document.removeEventListener("visibilitychange", onVisible);
      root.style.removeProperty("--vv-shift");
    };
  }, []);

  // 画面を移った時も直す(取り込みや AI 画面で書いた後、ホームへ戻るとずれたままだった。#244)
  useEffect(() => {
    scheduleRef.current();
  }, [pathname]);

  return null;
}

"use client";

import { useEffect } from "react";

/**
 * ソフトキーボードの高さを CSS 変数 --kb-inset(px)に入れる。
 * 画面下に固定した判断バーをキーボードの上へ持ち上げるために使う
 * (iOS はキーボードを出しても position: fixed の基準が縮まず、バーが隠れる)
 */
export function useKeyboardInset() {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const root = document.documentElement;
    const update = () => {
      const inset = Math.max(0, window.innerHeight - (vv.height + vv.offsetTop));
      root.style.setProperty("--kb-inset", `${Math.round(inset)}px`);
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
      root.style.removeProperty("--kb-inset");
    };
  }, []);
}

/** 描画している間だけキーボードの高さを測る(開いた時だけ持ち上げたい箱・シート用) */
export function KeyboardInset() {
  useKeyboardInset();
  return null;
}

/**
 * 画面下に固定した判断バーの高さを CSS 変数 --bar-h(px)に入れる。
 * 本文の下余白をバーの実際の高さに合わせ、小さい画面でバーが入力欄に重ならないようにする
 */
export function useFixedBarHeight(selector: string) {
  useEffect(() => {
    const root = document.documentElement;
    let observed: Element | null = null;
    const ro = new ResizeObserver(() => {
      if (observed) root.style.setProperty("--bar-h", `${Math.round(observed.getBoundingClientRect().height)}px`);
    });
    // バーは読み込み後に現れる・入れ替わるので、定期的に付け直す
    const attach = () => {
      const el = document.querySelector(selector);
      if (el === observed) return;
      if (observed) ro.unobserve(observed);
      observed = el;
      if (el) ro.observe(el);
      // バーが消えたら余白も外す(前のバーの高さが残り、下に空白ができた)
      else root.style.setProperty("--bar-h", "0px");
    };
    attach();
    const timer = setInterval(attach, 500);
    return () => {
      clearInterval(timer);
      ro.disconnect();
      root.style.removeProperty("--bar-h");
    };
  }, [selector]);
}

/**
 * 入力欄の下端が、画面下に固定したバー(とキーボード)より上に来るまでスクロールする。
 * scrollIntoView({ block: "center" }) はバーを数えないので、小さい画面では欄がバーの裏に残る
 */
export function revealAboveBar(el: HTMLElement, barSelector: string, gap = 12) {
  const bar = document.querySelector(barSelector);
  const vv = window.visualViewport;
  const viewBottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
  const barTop = bar ? Math.min(bar.getBoundingClientRect().top, viewBottom) : viewBottom;
  const rect = el.getBoundingClientRect();
  let delta = 0;
  if (rect.bottom > barTop - gap) delta = rect.bottom - (barTop - gap);
  // 欄が高くて上が切れるなら、上端を優先して見せる
  if (rect.top - delta < gap) delta = rect.top - gap;
  if (Math.abs(delta) < 2) return;
  let scroller: HTMLElement | null = el.parentElement;
  while (scroller) {
    const oy = getComputedStyle(scroller).overflowY;
    if ((oy === "auto" || oy === "scroll") && scroller.scrollHeight > scroller.clientHeight) break;
    scroller = scroller.parentElement;
  }
  (scroller ?? document.scrollingElement ?? document.documentElement).scrollBy({ top: delta, behavior: "smooth" });
}

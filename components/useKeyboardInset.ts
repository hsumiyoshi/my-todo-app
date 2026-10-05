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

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

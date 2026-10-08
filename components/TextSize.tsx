"use client";

import { useEffect, useState } from "react";
import { TEXT_SIZE_KEY } from "@/lib/textSize";

/** 文字の大きさの切り替え(標準/大)。サイドバーとスマホのメニューに置く */
export default function TextSizeToggle({ className = "ghost-btn" }: { className?: string }) {
  const [large, setLarge] = useState(false);
  useEffect(() => {
    setLarge(document.documentElement.dataset.textSize === "large");
  }, []);
  const toggle = () => {
    const next = !large;
    setLarge(next);
    if (next) document.documentElement.dataset.textSize = "large";
    else delete document.documentElement.dataset.textSize;
    try {
      if (next) localStorage.setItem(TEXT_SIZE_KEY, "large");
      else localStorage.removeItem(TEXT_SIZE_KEY);
    } catch {
      // 保存できなくても、今開いている間は切り替わる
    }
  };
  return (
    <button type="button" className={className} onClick={toggle} aria-pressed={large} title="文字の大きさを切り替える(この端末だけ)">
      <span aria-hidden>Aあ</span> 文字: {large ? "大" : "標準"}
    </button>
  );
}

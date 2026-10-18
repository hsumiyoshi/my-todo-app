"use client";

import { useCallback, useEffect, useRef } from "react";

/** 押す対象が替わってから、押下を受け付けるまでの時間 */
export const SETTLE_MS = 700;

/**
 * 押す対象(カードや報告の並び)が替わった直後の押下を捨てる(26回目)。
 * 1回押すと次のカードや報告が同じ位置に上がり、続けて押した2回目が、読んでいない物に当たっていた。
 * 読み直しで並びが替わった直後も同じ。key には、押す対象の並びを表す文字列を渡す
 */
export function useSettleGuard(key: string): () => boolean {
  const changedAt = useRef(0);
  const prevKey = useRef("");
  useEffect(() => {
    // 最初に出た時(前に何も無かった時)は止めない。替わった時だけ止める
    if (prevKey.current) changedAt.current = Date.now();
    prevKey.current = key;
  }, [key]);
  return useCallback(() => Date.now() - changedAt.current >= SETTLE_MS, []);
}

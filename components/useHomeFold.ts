"use client";

import { useEffect, useState } from "react";
import { HOME_FOLD_KEYS, homeFolded, homeFoldNext, type HomeFoldPart } from "@/lib/homeFold";
import { PHONE_MQ } from "./phone";

/**
 * スマホのホライズンで、上の欄を1行にたたむ開け閉め(#1597 の案A。決まりは lib/homeFold.ts)。
 * phone: いまスマホの画面か(PC ではたたまない)。folded: たたんでいるか。toggle: 開け閉めして、端末に覚える
 */
export function useHomeFold(part: HomeFoldPart): { phone: boolean; folded: boolean; toggle: () => void } {
  const [phone, setPhone] = useState(false);
  const [stored, setStored] = useState<string | null>(null);
  useEffect(() => {
    const mq = window.matchMedia(PHONE_MQ);
    const on = () => setPhone(mq.matches);
    on();
    mq.addEventListener("change", on);
    try {
      setStored(localStorage.getItem(HOME_FOLD_KEYS[part]));
    } catch {
      // 読めない時は、覚えていない時と同じ(スマホではたたむ)
    }
    return () => mq.removeEventListener("change", on);
  }, [part]);
  const folded = homeFolded(phone, stored);
  const toggle = () => {
    const next = homeFoldNext(folded);
    setStored(next);
    try {
      localStorage.setItem(HOME_FOLD_KEYS[part], next);
    } catch {
      // 覚えられなくても、この画面では切り替わる
    }
  };
  return { phone, folded, toggle };
}

"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * 書きかけの文を端末に控える(#1758)。面や窓を閉じても、別のアプリから戻って読み直しても、書きかけが消えない。
 * key は、返す相手(質問・報告)ごとに分ける。別の質問の欄に、前の書きかけを出さない。
 * 3つ目は、控えの読み直し。閉じる前の画面が送り終えた時に、送った文を欄に残さない(#1811)
 */
export function useDraft(key: string | null): [string, (v: string) => void, () => void] {
  const [text, setText] = useState("");
  const set = useCallback(
    (v: string) => {
      setText(v);
      if (!key) return;
      try {
        if (v) localStorage.setItem(key, v);
        else localStorage.removeItem(key);
      } catch {
        // 控えられない端末では、開いている間だけ残る
      }
    },
    [key]
  );
  useEffect(() => {
    if (!key) return;
    try {
      const kept = localStorage.getItem(key);
      // 先に書き始めていたら、書いている物を残す
      if (kept) setText((cur) => cur || kept);
    } catch {
      // 読めない端末では、空から始める
    }
  }, [key]);
  const reload = useCallback(() => {
    if (!key) return;
    try {
      setText(localStorage.getItem(key) ?? "");
    } catch {
      // 読めなければ、今の文を残す
    }
  }, [key]);
  return [text, set, reload];
}

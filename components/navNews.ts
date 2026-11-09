"use client";

import { useEffect } from "react";

/**
 * メニューの新着(#566)。おすすめ・聞き取りの画面を開いたら、データベースに印を付けて数を0にする(lib/navNews.ts)。
 * 数はメニューとサイドバーが /api/counts の news で受け取る。印を付けた後はこの知らせで取り直す
 */
export const NEWS_EVENT = "nav-news-seen";
export type NewsScreen = "suggest" | "voice";
export type NavNews = Record<NewsScreen, number>;

export const newsLabel = (n: number) => `新着 ${n > 99 ? "99+" : n}`;

/** 画面を開いた時に1回だけ呼ぶ。送れなくても画面は使える(次に開いた時に付け直す) */
export function useMarkSeen(screen: NewsScreen) {
  useEffect(() => {
    void fetch("/api/seen", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ screen }) })
      .then((r) => {
        if (r.ok) window.dispatchEvent(new CustomEvent(NEWS_EVENT, { detail: screen }));
      })
      .catch(() => {});
  }, [screen]);
}

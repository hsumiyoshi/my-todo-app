"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * 逆引きリファレンスの型を読む(リファレンスのページとパレットの検索が使う)。
 * 節目に型を並べる欄は、素通りされていたので外した(#807)。型は AI が質問に添える
 */

/** 逆引きリファレンスの型(サーバーの lib/reference.ts と同じ形) */
export interface RefItem {
  id: number;
  pattern: string;
  note: string;
  source?: string;
  url?: string;
  uses: number;
  /** AI が質問に添えた回数(#807) */
  attached: number;
}
export interface RefScene {
  no: number;
  title: string;
  when?: string;
  items: RefItem[];
}

/** 使った・直した時の合図(開いている画面のすべてで読み直す) */
const REF_EVENT = "todo:reference-changed";
/** 読み直した結果が届いた合図(同じ型を使う画面のすべてに配る) */
const REF_LOADED = "todo:reference-loaded";
let cache: RefScene[] | null = null;
let fetchedAt = 0;
let inflight: Promise<void> | null = null;

/** 型を読み直す。続けて呼ばれても1本にまとめ、5秒以内に読んだ物は使い回す(force で必ず読む) */
function refreshReference(force = false): Promise<void> {
  if (inflight) return inflight;
  if (!force && cache && Date.now() - fetchedAt < 5000) return Promise.resolve();
  inflight = fetch("/api/reference")
    .then((r) => (r.ok ? r.json() : null))
    .then((d: { scenes?: RefScene[] } | null) => {
      if (!d?.scenes) return;
      cache = d.scenes;
      fetchedAt = Date.now();
      window.dispatchEvent(new CustomEvent(REF_LOADED));
    })
    .catch(() => {
      // 読めなくても他の操作は困らない(型が出ないだけ)
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/**
 * 場面ごとの型。前に読んだ物をすぐ出し、画面を開いた時とアプリに戻った時に読み直す。
 * AIが set_reference で型を変えても、前は当てた時しか読み直さず、開いている間は古い型のままだった(#202)
 */
export function useReference(): RefScene[] | null {
  const [scenes, setScenes] = useState<RefScene[] | null>(cache);
  const sync = useCallback(() => setScenes(cache), []);
  useEffect(() => {
    void refreshReference();
    const changed = () => void refreshReference(true);
    const visible = () => {
      if (document.visibilityState === "visible") void refreshReference();
    };
    window.addEventListener(REF_LOADED, sync);
    window.addEventListener(REF_EVENT, changed);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.removeEventListener(REF_LOADED, sync);
      window.removeEventListener(REF_EVENT, changed);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [sync]);
  return scenes;
}

/** 型を直した・消した後に、開いている画面のすべてで読み直す */
export function reloadReference() {
  window.dispatchEvent(new CustomEvent(REF_EVENT));
}


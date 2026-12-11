"use client";

/**
 * 秘書長からの質問(#1336)の、答えていない数。受付を開くボタン(サイドバー・右の列・AI の画面・スマホの丸いボタン)に小さく出す。
 * ボタンはいくつもあるので、数は1か所で持ち、読み直しも1回にまとめる。
 * 読み直すのは、開いた時・画面に戻った時・受付の窓で答えた時(通知は送らない。人間が決めた)
 */
import { useEffect, useState } from "react";

/** 数が変わった知らせ */
const EVENT = "todo:chief-asks";
const g = globalThis as unknown as { __chiefAsks?: { count: number; loaded: boolean; inflight: Promise<void> | null } };
const store = () => (g.__chiefAsks ??= { count: 0, loaded: false, inflight: null });

/** 数を置き換える(受付の窓が、読み直した数を渡す) */
export function setChiefAskCount(n: number) {
  const s = store();
  s.loaded = true;
  if (s.count === n) return;
  s.count = n;
  window.dispatchEvent(new CustomEvent(EVENT, { detail: { count: n } }));
}

/** サーバーから読み直す(同時に何度呼ばれても、1回だけ読む)。読めない時(ログイン前・電波)は前の数のまま */
export function refreshChiefAsks(): Promise<void> {
  const s = store();
  if (s.inflight) return s.inflight;
  s.inflight = fetch("/api/clone/asks/count", { cache: "no-store" })
    .then((r) => (r.ok ? (r.json() as Promise<{ open?: number }>) : null))
    .then((d) => {
      if (d && typeof d.open === "number") setChiefAskCount(d.open);
    })
    .catch(() => {})
    .finally(() => {
      s.inflight = null;
    });
  return s.inflight;
}

/** 答えていない秘書長からの質問の数 */
export function useChiefAskCount(): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    setCount(store().count);
    const on = (e: Event) => setCount((e as CustomEvent<{ count: number }>).detail?.count ?? 0);
    window.addEventListener(EVENT, on);
    if (!store().loaded) void refreshChiefAsks();
    const onVisible = () => {
      if (!document.hidden) void refreshChiefAsks();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener(EVENT, on);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  return count;
}

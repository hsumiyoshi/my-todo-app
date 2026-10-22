"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";

/**
 * iOS でキーボードを閉じた後、画面下に固定した＋・カメラ・メニューのボタンが、キーボードの高さのまま上に残ることがある。
 * WebKit が表示領域を元に戻さない不具合(iOS 26 で報告が多い)。現れ方が2つある。
 * - 表示領域(visualViewport)だけがずれたまま残る。ずれは visualViewport で測れる(#240)
 * - ホーム画面アプリで、innerHeight・visualViewport・100dvh が揃って低いまま残る。揃っているので、測ってもずれが0に見えた(#244)
 * 後者は、それまでに見た一番高い innerHeight を覚えておき、それより低いままなら「戻っていない」とみなす。
 * 一番高い値は端末に残す(#322)。低いまま読み込み直されると、その低さを「一番高い」と覚えてしまい、ずれを見逃した。
 * 対策:
 * - キーボードを閉じた時・画面を移った時・アプリに戻った時に、一番外側の箱(.app)を出し入れして測り直させる
 * - それでも戻らなければ、低いままの分だけボタンを下へ送る(--vv-shift。globals.css)
 */

const EDITABLE = "input, textarea, select, [contenteditable='true']";
/** これより小さい差は、測り方の揺れとみなす(ホーム画面アプリにはツールバーの出し入れが無い) */
export const STUCK_MARGIN = 40;

/** ボタンを下へ送る量(px)。表示領域の下端が、固定の基準(レイアウトの表示領域)の下端より下にある分。キーボード表示中(上にある時)は送らない */
export function vvShift(innerHeight: number, vvHeight: number, vvOffsetTop: number): number {
  return Math.max(0, Math.round(vvOffsetTop + vvHeight - innerHeight));
}

/** 一番高かった画面の高さを端末に残す鍵。読み込み直しても覚えておく(#322) */
const MAX_KEY = "vv-max-height";
/** 測り値の記録を残す鍵。?vvlog を付けて開くと見られる(次にずれた時の手がかり) */
const LOG_KEY = "vv-log";
const LOG_SIZE = 20;

/** 一番高い値を更新する。画面(screen)より高い値は測り違いとみなし、画面の高さで止める */
export function nextMaxHeight(prev: number | undefined, innerHeight: number, screenLimit: number): number {
  const h = Math.max(prev ?? 0, innerHeight);
  return screenLimit > 0 ? Math.min(h, screenLimit) : h;
}

/** 画面の高さが、それまでに見た一番高い値より低いまま残った分(px)。揺れ(STUCK_MARGIN 未満)は0 */
export function stuckShift(innerHeight: number, maxHeight: number): number {
  const gap = Math.round(maxHeight - innerHeight);
  return gap >= STUCK_MARGIN ? gap : 0;
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 保存できない時(プライベートブラウズなど)は、この読み込みの間だけ覚える
  }
}

type LogEntry = { at: string; why: string; ih: number; vh: number; vt: number; sh: number; max: number; shift: number };

function editableFocused(): boolean {
  const el = document.activeElement;
  return !!el && el instanceof HTMLElement && el.matches(EDITABLE);
}

/** ホーム画面アプリとして開いているか。Safari ではツールバーの出し入れで高さが変わるので、低いままの判定をしない */
function isStandalone(): boolean {
  return window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export default function ViewportHeal() {
  const pathname = usePathname();
  const scheduleRef = useRef<(why: string) => void>(() => {});
  const [showLog, setShowLog] = useState(false);

  useEffect(() => {
    const vv = window.visualViewport;
    const root = document.documentElement;
    const standalone = isStandalone();
    // 縦と横で、幅ごとに別に覚える(iPad で窓の大きさを変えた時に、別の画面として扱う)
    const maxH = readJson<Record<string, number>>(MAX_KEY, {});
    const landscape = () => window.innerWidth > window.innerHeight;
    const key = () => `${landscape() ? "landscape" : "portrait"}:${window.innerWidth}`;
    // 画面(screen)の縦横は端末により回転で入れ替わらないので、向きに合わせて長い辺・短い辺を使う
    const screenLimit = () => {
      const s = window.screen;
      return landscape() ? Math.min(s.width, s.height) : Math.max(s.width, s.height);
    };
    const maxFor = () => Math.min(maxH[key()] ?? 0, screenLimit() || Infinity);
    const remember = () => {
      if (editableFocused()) return; // キーボード表示中の高さは覚えない
      const k = key();
      const next = nextMaxHeight(maxH[k], window.innerHeight, screenLimit());
      if (next === maxH[k]) return;
      maxH[k] = next;
      if (standalone) writeJson(MAX_KEY, maxH);
    };
    const stuck = () => (standalone && !editableFocused() ? stuckShift(window.innerHeight, maxFor()) : 0);
    const shiftNow = () => Math.max(vv ? vvShift(window.innerHeight, vv.height, vv.offsetTop) : 0, stuck());
    const log = (why: string) => {
      const entries = readJson<LogEntry[]>(LOG_KEY, []);
      entries.push({
        at: new Date().toISOString(),
        why,
        ih: window.innerHeight,
        vh: Math.round(vv?.height ?? 0),
        vt: Math.round(vv?.offsetTop ?? 0),
        sh: screenLimit(),
        max: maxFor(),
        shift: shiftNow(),
      });
      writeJson(LOG_KEY, entries.slice(-LOG_SIZE));
    };

    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        root.style.setProperty("--vv-shift", `${shiftNow()}px`);
      });
    };
    const heal = (why: string) => {
      if (editableFocused()) return; // 次の欄へ移っただけ(キーボードは出たまま)
      if (standalone) log(why);
      if (stuck() > 0) {
        // 一番外側の箱を出し入れして、WebKit に表示領域を測り直させる(スクロールの位置は戻す)
        const app = document.querySelector<HTMLElement>(".app");
        const y = window.scrollY;
        if (app) {
          app.style.display = "none";
          void app.offsetHeight;
          app.style.display = "";
          void app.offsetHeight;
        }
        window.scrollTo({ top: y, behavior: "instant" });
      }
      // 1px だけ送って戻すと、表示領域のずれが直ることがある(上端にいる時は下へ送って戻す)
      const dir = window.scrollY > 0 ? -1 : 1;
      window.scrollBy({ top: dir, behavior: "instant" });
      window.scrollBy({ top: -dir, behavior: "instant" });
      remember();
      update();
    };
    // キーボードが閉じ切るまで待ってから直す(閉じる動きの途中で測ると、まだ低い)
    let timers: number[] = [];
    const schedule = (why: string) => {
      timers.forEach((t) => clearTimeout(t));
      timers = [300, 1000].map((ms) => window.setTimeout(() => heal(`${why}+${ms}`), ms));
    };
    scheduleRef.current = schedule;

    let lastHeight = vv?.height ?? window.innerHeight;
    const onResize = () => {
      const h = vv?.height ?? window.innerHeight;
      // 表示領域が大きく広がった = キーボードが閉じた(送った後に欄が消えると、focusout が来ないことがある)
      if (h - lastHeight > 80) schedule("resize");
      lastHeight = h;
      remember();
      update();
    };
    const onFocusOut = (e: FocusEvent) => {
      if (e.target instanceof HTMLElement && e.target.matches(EDITABLE)) schedule("focusout");
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") schedule("visible");
    };
    remember();
    update();
    vv?.addEventListener("resize", onResize);
    vv?.addEventListener("scroll", update);
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", update, { passive: true });
    document.addEventListener("focusout", onFocusOut);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelAnimationFrame(frame);
      timers.forEach((t) => clearTimeout(t));
      scheduleRef.current = () => {};
      vv?.removeEventListener("resize", onResize);
      vv?.removeEventListener("scroll", update);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", update);
      document.removeEventListener("focusout", onFocusOut);
      document.removeEventListener("visibilitychange", onVisible);
      root.style.removeProperty("--vv-shift");
    };
  }, []);

  // 画面を移った時も直す(取り込みや AI 画面で書いた後、ホームへ戻るとずれたままだった。#244)
  useEffect(() => {
    scheduleRef.current(`path:${pathname}`);
  }, [pathname]);

  useEffect(() => {
    setShowLog(new URLSearchParams(window.location.search).has("vvlog"));
  }, [pathname]);

  return showLog ? <ViewportLog /> : null;
}

/** 測り値の記録(?vvlog を付けて開いた時だけ)。ずれた時のスクショで、どの値が狂ったかを見る */
function ViewportLog() {
  const [now, setNow] = useState("");
  const [entries, setEntries] = useState<LogEntry[]>([]);
  useEffect(() => {
    const read = () => {
      const vv = window.visualViewport;
      setNow(
        `今 ih=${window.innerHeight} vh=${Math.round(vv?.height ?? 0)} vt=${Math.round(vv?.offsetTop ?? 0)} ` +
          `screen=${window.screen.width}x${window.screen.height} shift=${getComputedStyle(document.documentElement).getPropertyValue("--vv-shift") || "-"}`,
      );
      setEntries(readJson<LogEntry[]>(LOG_KEY, []));
    };
    read();
    const id = window.setInterval(read, 1000);
    return () => clearInterval(id);
  }, []);
  return (
    <pre className="vv-log" aria-label="画面の測り値の記録">
      {now}
      {"\n"}
      {entries
        .slice()
        .reverse()
        .map((e) => `${new Date(e.at).toLocaleTimeString("ja-JP")} ${e.why} ih=${e.ih} vh=${e.vh} vt=${e.vt} sh=${e.sh} max=${e.max} shift=${e.shift}`)
        .join("\n")}
    </pre>
  );
}

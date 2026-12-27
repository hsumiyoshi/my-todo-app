"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";

/**
 * iOS でキーボードを閉じた後、画面下に固定した＋・カメラ・メニューのボタンが、キーボードの高さのまま上に残ることがある。
 * WebKit が表示領域を元に戻さない不具合(iOS 26 で報告が多い)。現れ方が2つある。
 * - 表示領域(visualViewport)だけがずれたまま残る。ずれは visualViewport で測れる(#240)
 * - ホーム画面アプリで、innerHeight・visualViewport・100dvh が揃って低いまま残る。揃っているので、測ってもずれが0に見えた(#244)
 * - アプリに戻った時、visualViewport の高さだけが低いまま残る。スクロールした分だけボタンが上がる(#342。サーバーの測り値で分かった)
 * 後者は、それまでに見た一番高い innerHeight を覚えておき、それより低いままなら「戻っていない」とみなす。
 * 一番高い値は端末に残す(#322)。低いまま読み込み直されると、その低さを「一番高い」と覚えてしまい、ずれを見逃した。
 * ステータスバーの分だけ低い時は、戻っていないのでなく表示の姿が違う(#379)。一度だけ画面いっぱい(932)で開いた後、
 * ふだんの高さ(873)を「59px 低いまま」とみなしてボタンを画面の外へ送っていた。
 * 対策:
 * - キーボードを閉じた時・画面を移った時・アプリに戻った時に、一番外側の箱(.app)を出し入れして測り直させる
 * - それでも戻らなければ、低いままの分だけボタンを下へ送る(--vv-shift。globals.css)
 * 4回目(#333)も推測では原因を絞れなかった。測り値をサーバーにも送り、ずれた時刻の値を読めるようにする(lib/viewportLog.ts)
 */

const EDITABLE = "input, textarea, select, [contenteditable='true']";
/** これより小さい差は、測り方の揺れとみなす(ホーム画面アプリにはツールバーの出し入れが無い) */
export const STUCK_MARGIN = 40;
/**
 * ホーム画面アプリは、ステータスバーの分だけ高さの違う姿で開くことがある(#379。iPhone で 932 と 873)。
 * 一番高い値との差がこれより小さい時は、低いまま残ったのでなく姿が違うとみなす。
 * ステータスバー(20〜62px)より大きく、キーボード(本番の測り値で 170px 以上)より十分小さい
 */
export const MODE_GAP = 80;

/** 画面が止まってから直すまでの間(ms)。動いている途中に直すと、なめらかな移動がその場で止まる(#1758) */
const STILL_MS = 150;

/** ボタンを下へ送る量(px)。表示領域の下端が、固定の基準(レイアウトの表示領域)の下端より下にある分。キーボード表示中(上にある時)は送らない */
export function vvShift(innerHeight: number, vvHeight: number, vvOffsetTop: number): number {
  return Math.max(0, Math.round(vvOffsetTop + vvHeight - innerHeight));
}

/** 一番高かった画面の高さを端末に残す鍵。読み込み直しても覚えておく(#322) */
const MAX_KEY = "vv-max-height";
/** 測り値の記録を残す鍵。?vvlog を付けて開くと見られる(次にずれた時の手がかり) */
const LOG_KEY = "vv-log";
const LOG_SIZE = 60;
/** サーバーへ送る間隔と、送れない間に貯める件数 */
const SEND_MS = 10_000;
const SEND_KEEP = 200;
/** 変わっていないか見張る間隔(どの合図も来ないままずれた時の分) */
const TICK_MS = 15_000;

/**
 * 一番高い値を更新する。画面(screen)より高い値は測り違いとみなし、画面の高さで止める。
 * 少しだけ低い(MODE_GAP 未満)時は姿が変わったとみなし、今の高さに合わせる(#379)
 */
export function nextMaxHeight(prev: number | undefined, innerHeight: number, screenLimit: number): number {
  const gap = (prev ?? 0) - innerHeight;
  const h = gap > 0 && gap < MODE_GAP ? innerHeight : Math.max(prev ?? 0, innerHeight);
  return screenLimit > 0 ? Math.min(h, screenLimit) : h;
}

/** 画面の高さが、それまでに見た一番高い値より低いまま残った分(px)。姿の違い(MODE_GAP 未満)は0 */
export function stuckShift(innerHeight: number, maxHeight: number): number {
  const gap = Math.round(maxHeight - innerHeight);
  return gap >= MODE_GAP ? gap : 0;
}

/**
 * 表示領域だけが縮んだまま残った時(キーボードを出していないのに visualViewport.height が低い)に、
 * 画面下に固定したボタンが上へずれた分(px)。画面下に置いた見えない固定の印(markBottom)の位置で測る。
 * 4回目(#342)の測り値: 表示領域 527(画面 873)のまま 236px スクロールすると、＋の下端が 857 → 621 と、ちょうど 236px 上がった。
 * vvShift は「表示領域の下端が下にある分」だけを見るので、この時は負になり0だった
 */
export function driftShift(innerHeight: number, vvHeight: number, vvScale: number, markBottom: number, editing: boolean): number {
  // キーボード表示中は動かさない(ボタンは隠している)
  if (editing) return 0;
  // 指で拡大している時は、表示領域が縮むのが正しい
  if (Math.abs(vvScale - 1) > 0.01) return 0;
  // 表示領域が縮んでいない時(ふだん・端での跳ね返り)は送らない
  if (innerHeight - vvHeight < STUCK_MARGIN) return 0;
  return Math.max(0, Math.round(innerHeight - markBottom));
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

type LogEntry = {
  at: string;
  why: string;
  ih: number;
  vh: number;
  vt: number;
  sh: number;
  max: number;
  shift: number;
  /** レイアウトの表示領域の高さ(documentElement.clientHeight) */
  doc?: number;
  /** 100dvh・100lvh の実寸 */
  dvh?: number;
  lvh?: number;
  /** ＋の下端(画面の上からの px)。ずれた時は、画面の高さより大きく上に出る */
  fab?: number;
  sy?: number;
  w?: number;
  /** キーボードを出す欄を選んでいたか。el は選んでいた物(input:text など) */
  kb?: boolean;
  el?: string;
  /** 画面下に固定した印の下端(ずれていなければ ih と同じ)と、拡大率の100倍 */
  fx?: number;
  sc?: number;
};

/** 変わった時だけ残す時に比べる項目(スクロールの位置は比べない) */
const SIG_KEYS = ["ih", "vh", "vt", "doc", "dvh", "lvh", "fab", "fx", "shift", "kb"] as const;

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
    // 画面下に固定した見えない印。固定のボタンと同じ所に置き、ずれた分を測る(#342)
    const mark = document.createElement("div");
    mark.className = "vv-mark";
    mark.setAttribute("aria-hidden", "true");
    mark.style.cssText = "position:fixed;left:0;bottom:0;width:0;height:0;visibility:hidden;pointer-events:none";
    document.body.appendChild(mark);
    const markBottom = () => mark.getBoundingClientRect().bottom;
    const drift = () => (vv ? driftShift(window.innerHeight, vv.height, vv.scale ?? 1, markBottom(), editableFocused()) : 0);
    const shiftNow = () => Math.max(vv ? vvShift(window.innerHeight, vv.height, vv.offsetTop) : 0, stuck(), drift());

    // 100dvh・100lvh の実寸を測る見えない箱(記録を残すホーム画面アプリの時だけ置く)
    const probe = (height: string) => {
      const d = document.createElement("div");
      d.setAttribute("aria-hidden", "true");
      d.style.cssText = `position:absolute;top:0;left:0;width:0;height:${height};visibility:hidden;pointer-events:none`;
      document.body.appendChild(d);
      return d;
    };
    const dvhProbe = standalone ? probe("100dvh") : null;
    const lvhProbe = standalone ? probe("100lvh") : null;
    const measure = (why: string): LogEntry => {
      const el = document.activeElement;
      const fab = document.querySelector<HTMLElement>(".add-fab");
      return {
        at: new Date().toISOString(),
        why: why.slice(0, 60),
        ih: window.innerHeight,
        vh: Math.round(vv?.height ?? 0),
        vt: Math.round(vv?.offsetTop ?? 0),
        sh: screenLimit(),
        max: maxFor(),
        shift: shiftNow(),
        doc: root.clientHeight,
        dvh: dvhProbe?.offsetHeight,
        lvh: lvhProbe?.offsetHeight,
        fab: fab ? Math.round(fab.getBoundingClientRect().bottom) : undefined,
        sy: Math.round(window.scrollY),
        w: window.innerWidth,
        kb: editableFocused(),
        el: el && el !== document.body ? `${el.tagName.toLowerCase()}${el instanceof HTMLInputElement ? `:${el.type}` : ""}` : undefined,
        fx: Math.round(markBottom()),
        sc: Math.round((vv?.scale ?? 1) * 100),
      };
    };

    // 記録は端末に残し、サーバーにも送る(ホーム画面アプリの時だけ)
    let lastSig = "";
    let pending: LogEntry[] = [];
    let sendTimer = 0;
    let sending = false;
    const send = () => {
      window.clearTimeout(sendTimer);
      sendTimer = 0;
      if (sending || pending.length === 0) return;
      const batch = pending.slice(0, 40);
      sending = true;
      fetch("/api/viewport-log", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entries: batch }),
        keepalive: true,
      })
        .then((r) => {
          // 読めないと断られた分は捨てる。ログインが切れた時などは残して、次の記録の時に送り直す
          if (r.ok || r.status === 400 || r.status === 413) pending = pending.slice(batch.length);
        })
        .catch(() => {})
        .finally(() => {
          sending = false;
        });
    };
    const scheduleSend = () => {
      if (!sendTimer) sendTimer = window.setTimeout(send, SEND_MS);
    };
    /** force でなければ、前の記録と同じ値の時は残さない */
    const log = (why: string, force = true) => {
      if (!standalone) return;
      const e = measure(why);
      const sig = SIG_KEYS.map((k) => String(e[k])).join(",");
      if (!force && sig === lastSig) return;
      lastSig = sig;
      const entries = readJson<LogEntry[]>(LOG_KEY, []);
      entries.push(e);
      writeJson(LOG_KEY, entries.slice(-LOG_SIZE));
      pending = [...pending, e].slice(-SEND_KEEP);
      scheduleSend();
    };

    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        root.style.setProperty("--vv-shift", `${shiftNow()}px`);
      });
    };
    // 画面を開いた直後に「報告を読む」を押すと、下の 1px の送りが移動を打ち消し、報告まで届かなかった(#1758)
    let movedAt = -Infinity;
    const noteMove = () => {
      movedAt = performance.now();
    };
    const heal = (why: string) => {
      if (editableFocused()) return; // 次の欄へ移っただけ(キーボードは出たまま)
      const wait = STILL_MS - (performance.now() - movedAt);
      if (wait > 0) {
        timers.push(window.setTimeout(() => heal(why), Math.ceil(wait)));
        return;
      }
      log(why);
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
      // 裏に回る時は、貯めた記録をすぐ送る(そのまま読み込み直されると消える)
      else send();
    };
    // スクロールが止まった時と、一定の間隔で、値が変わっていれば残す
    let scrollTimer = 0;
    const onScrollEnd = () => {
      window.clearTimeout(scrollTimer);
      scrollTimer = window.setTimeout(() => log("scroll", false), 1000);
    };
    const tick = window.setInterval(() => {
      if (document.visibilityState === "visible") log("tick", false);
    }, TICK_MS);
    remember();
    update();
    log("load");
    vv?.addEventListener("resize", onResize);
    vv?.addEventListener("scroll", update);
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("scroll", onScrollEnd, { passive: true });
    window.addEventListener("scroll", noteMove, { passive: true });
    window.addEventListener("click", noteMove, true);
    document.addEventListener("focusout", onFocusOut);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelAnimationFrame(frame);
      timers.forEach((t) => clearTimeout(t));
      clearTimeout(scrollTimer);
      clearInterval(tick);
      send();
      dvhProbe?.remove();
      lvhProbe?.remove();
      mark.remove();
      scheduleRef.current = () => {};
      vv?.removeEventListener("resize", onResize);
      vv?.removeEventListener("scroll", update);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", update);
      window.removeEventListener("scroll", onScrollEnd);
      window.removeEventListener("scroll", noteMove);
      window.removeEventListener("click", noteMove, true);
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
        .map(
          (e) =>
            `${new Date(e.at).toLocaleTimeString("ja-JP")} ${e.why} ih=${e.ih} vh=${e.vh} vt=${e.vt} sh=${e.sh} max=${e.max} shift=${e.shift}` +
            ` doc=${e.doc ?? "-"} dvh=${e.dvh ?? "-"} lvh=${e.lvh ?? "-"} fab=${e.fab ?? "-"} fx=${e.fx ?? "-"}${e.kb ? ` kb=${e.el ?? "?"}` : ""}`,
        )
        .join("\n")}
    </pre>
  );
}

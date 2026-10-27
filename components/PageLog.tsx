"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { pagePath } from "@/lib/pagePath";
import { OPEN_TASK_EVENT } from "./taskActions";
import { PHONE_MQ } from "./phone";

/**
 * 画面の行き来を記録してサーバーへ送る(#359。lib/pageLog.ts)。導線と使い勝手を直す材料にする。
 * 送るのは画面の道(タスクの番号とタグの名前は伏せる)・滞在の長さ・端末の別・通知から開いたかだけ
 */

/** 送るまで待つ時間。離れる時はすぐ送る */
const SEND_MS = 15_000;
/** 送れない時に端末に持っておく件数 */
const PENDING_KEEP = 200;
/** これより長く離れて戻ったら、新しい1回の利用として数える */
const NEW_VISIT_MS = 30 * 60_000;
/**
 * 今の画面と1回の利用の印を、タブの中に持つ。読み込み直した時や、通知を押して開き直した時も、
 * 30分以内なら同じ1回の利用として続ける(続けないと、読み込み直すたびに「開いた」と数えてしまう)
 */
const STATE_KEY = "pagelog-state";

type Entry = { at: string; kind: "view" | "modal" | "leave"; path: string; from?: string; stayMs?: number; src?: string; device: "phone" | "pc"; app: boolean; sid: string };
/** path・since は今の画面と開いた時刻、seen は最後に見えていた時刻、hidden は離れているか */
type State = { sid: string; path: string; since: number; seen: number; hidden: boolean };

const newSid = () => Math.random().toString(36).slice(2, 12).padEnd(8, "0");

function readState(): State | null {
  try {
    const s = JSON.parse(sessionStorage.getItem(STATE_KEY) ?? "null") as State | null;
    return s && typeof s.sid === "string" && /^[a-z0-9]{6,16}$/.test(s.sid) && typeof s.path === "string" && Number.isFinite(s.since) && Number.isFinite(s.seen) ? s : null;
  } catch {
    return null;
  }
}

function writeState(s: State) {
  try {
    sessionStorage.setItem(STATE_KEY, JSON.stringify(s));
  } catch {}
}

function isStandalone(): boolean {
  return window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

/**
 * ルートの layout に置く(画面ごとの Shell に置くと、画面を移るたびに作り直され、前の画面が分からない)
 */
export default function PageLog() {
  const pathname = usePathname();
  const viewRef = useRef<((pathname: string) => void) | null>(null);

  useEffect(() => {
    const start = Date.now();
    const saved = readState();
    const resumed = saved && start - saved.seen <= NEW_VISIT_MS ? saved : null;
    let sid = resumed?.sid ?? newSid();
    // 離れている間に開き直した時は、離れていた時間を滞在に数えない
    let current: { path: string; since: number } | null = resumed ? { path: resumed.path, since: resumed.hidden ? start : resumed.since } : null;
    let hiddenAt = 0;
    let pending: Entry[] = [];
    let timer = 0;
    let sending = false;
    const base = () => ({ device: window.matchMedia(PHONE_MQ).matches ? ("phone" as const) : ("pc" as const), app: isStandalone(), sid });
    const save = (hidden = false) => {
      if (current) writeState({ sid, path: current.path, since: current.since, seen: Date.now(), hidden });
    };

    const send = () => {
      window.clearTimeout(timer);
      timer = 0;
      if (sending || pending.length === 0) return;
      const batch = pending.slice(0, 50);
      sending = true;
      fetch("/api/page-log", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ entries: batch }), keepalive: true })
        .then((r) => {
          // 読めないと断られた分は捨てる。ログインが切れた時などは残して、次に送り直す
          if (r.ok || r.status === 400 || r.status === 403 || r.status === 413) pending = pending.slice(batch.length);
        })
        .catch(() => {})
        .finally(() => {
          sending = false;
        });
    };
    const push = (e: Omit<Entry, "at" | "device" | "app" | "sid">) => {
      pending = [...pending, { at: new Date().toISOString(), ...base(), ...e }].slice(-PENDING_KEEP);
      if (!timer) timer = window.setTimeout(send, SEND_MS);
    };

    const view = (pathname: string) => {
      // ログインの画面は記録しない(ログインの前は送れない)
      if (pathname === "/login") return;
      const url = new URL(window.location.href);
      // 引数は、URL がもう移った後の時だけ読む
      const path = pagePath(url.pathname === pathname ? url.pathname + url.search : pathname);
      const now = Date.now();
      // 通知から開いた時は、通知の種類を残してから URL から外す(読み込み直しで2回数えない)
      const src = url.searchParams.get("src");
      if (src) {
        url.searchParams.delete("src");
        window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
      }
      if (current?.path === path && !src) return;
      push({ kind: "view", path, ...(current ? { from: current.path, stayMs: now - current.since } : {}), ...(src?.startsWith("push-") ? { src } : {}) });
      current = { path, since: now };
      save();
    };
    viewRef.current = view;
    view(window.location.pathname);

    const onVisibility = () => {
      const now = Date.now();
      if (document.visibilityState === "hidden") {
        if (current) push({ kind: "leave", path: current.path, stayMs: now - current.since });
        hiddenAt = now;
        save(true);
        send();
        return;
      }
      if (!hiddenAt || !current) return;
      // 離れていた時間は滞在に数えない。長く離れて戻ったら、新しい1回の利用にする
      if (now - hiddenAt > NEW_VISIT_MS) {
        sid = newSid();
        push({ kind: "view", path: current.path });
      }
      current = { path: current.path, since: now };
      hiddenAt = 0;
      save();
    };
    const onModal = () => {
      if (current) push({ kind: "modal", path: "/tasks/:id", from: current.path });
    };
    const onPageHide = () => {
      save(document.visibilityState === "hidden");
      send();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener(OPEN_TASK_EVENT, onModal);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener(OPEN_TASK_EVENT, onModal);
      send();
    };
  }, []);

  // 画面を移ったら記録する(最初の1回は上の準備の中で記録する)
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    viewRef.current?.(pathname);
  }, [pathname]);

  return null;
}

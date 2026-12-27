"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { eveningGate, eveningPhase, type EveningView } from "@/lib/evening/rules";
import { REFRESH_EVENT } from "./QuickAdd";
import { fetchWithTimeout, jaError, showToast } from "./taskActions";
import { usePolling } from "./usePolling";

export interface EveningSend {
  act: "run" | "stop" | "done" | "choose" | "stuck" | "later" | "first" | "undo" | "rest" | "wake";
  id?: number;
  text?: string;
  option?: number;
  reason?: string;
}

export interface Evening {
  view: EveningView | null;
  /** 秘書が、いま順番を作っている */
  making: boolean;
  /** 1度は読んだか(20時より前は、読まずに true) */
  ready: boolean;
  /** 今の時刻。残り時間を数え直すのに使う */
  now: number;
  /** 済むまで、AI の画面を件数だけにする間か */
  gate: boolean;
  send: (body: EveningSend) => Promise<EveningView | null>;
}

const TICK_MS = 20_000;
/** 順番を作っている間に、読み直す間隔 */
const MAKING_MS = 4_000;

/** 今夜の順番(#1759)を読み、押した事を送る。ホームと AI の画面で使う。20時より前は、サーバーに聞かない */
export function useEvening(): Evening {
  const [view, setView] = useState<EveningView | null>(null);
  const [making, setMaking] = useState(false);
  const [ready, setReady] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const seq = useRef(0);
  const load = useCallback(async () => {
    setNow(Date.now());
    const mine = ++seq.current;
    if (eveningPhase(new Date()) === "before") {
      setView(null);
      setMaking(false);
      setReady(true);
      return;
    }
    const res = await fetchWithTimeout("/api/evening").catch(() => null);
    const data = res?.ok ? ((await res.json().catch(() => null)) as { evening: EveningView | null; making?: boolean } | null) : null;
    if (mine !== seq.current) return;
    // 読めない時は、前の順番を出したままにする
    if (data) {
      setView(data.evening);
      setMaking(!!data.making);
    }
    setReady(true);
  }, []);
  useEffect(() => {
    void load();
    const again = () => void load();
    window.addEventListener(REFRESH_EVENT, again);
    const id = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => {
      window.removeEventListener(REFRESH_EVENT, again);
      clearInterval(id);
    };
  }, [load]);
  usePolling(load, making ? MAKING_MS : 15_000, { whileEditing: true });

  const send = useCallback(async (body: EveningSend) => {
    const mine = ++seq.current;
    try {
      const res = await fetchWithTimeout("/api/evening", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = (await res.json().catch(() => null)) as { evening?: EveningView | null; error?: string } | null;
      if (!res.ok || !data) {
        showToast({ text: `できませんでした: ${jaError(data?.error ?? String(res.status))}`, tone: "error" });
        return null;
      }
      if (mine === seq.current) setView(data.evening ?? null);
      setNow(Date.now());
      // 今日やる・一覧・通知の数を、押した後の様子にそろえる
      window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
      return data.evening ?? null;
    } catch {
      showToast({ text: "つながらないため送れませんでした。電波の良い所でもう一度押してください", tone: "error" });
      return null;
    }
  }, []);

  const gate = useMemo(() => eveningGate(view, now), [view, now]);
  return { view, making, ready, now, gate, send };
}

"use client";

import { useCallback, useEffect, useState } from "react";
import { REFRESH_EVENT } from "./QuickAdd";
import { fetchWithTimeout } from "./taskActions";
import { usePolling } from "./usePolling";
import type { ApiTask } from "./types";
import { todayKey } from "@/lib/todayMarkRules";

/**
 * 今日やる(#1477)の読み込み。ホームの今日やる・目標の欄(#1483)・タイムラインの番号の丸が使う。
 * 目標の欄(components/TodayThree.tsx)と今日やる(components/TodayMark.tsx)の両方から読むので、
 * 互いに読み合わないよう、ここに分けた
 */

/** 画面の時計で、今日やるの日を決める。1分ごとに見直す(朝4時を跨いだら読み直す) */
export function useTodayKey(): string {
  const [day, setDay] = useState(() => todayKey());
  useEffect(() => {
    const id = setInterval(() => setDay((cur) => (cur === todayKey() ? cur : todayKey())), 60_000);
    return () => clearInterval(id);
  }, []);
  return day;
}

/** 分野(テーマ)の id と名前(#1483)。/api/today が返す */
export interface TodayTheme {
  id: string;
  name: string;
}

/** その日の今日やる(済んだ物を含む)。旗や番号を変えた合図(REFRESH_EVENT)で読み直す */
export function useToday(active = true) {
  const day = useTodayKey();
  const [data, setData] = useState<{ date: string; tasks: ApiTask[]; themes?: TodayTheme[] } | null>(null);
  const load = useCallback(async () => {
    if (!active) return;
    try {
      const r = await fetchWithTimeout("/api/today");
      if (r.ok) setData((await r.json()) as { date: string; tasks: ApiTask[]; themes?: TodayTheme[] });
    } catch {
      // つながらない時は、前に読んだ物のまま
    }
  }, [active]);
  useEffect(() => {
    void load();
    window.addEventListener(REFRESH_EVENT, load);
    return () => window.removeEventListener(REFRESH_EVENT, load);
  }, [load, day]);
  usePolling(load, 60_000);
  // 日はサーバーが返した物を使う(画面の時計が朝4時を跨いだら、上の effect が読み直す)
  return { day: data?.date ?? day, tasks: data?.tasks ?? null, themes: data?.themes ?? [], reload: load };
}

"use client";

import { useEffect, useState } from "react";
import { todayLocal } from "./dates";

/**
 * 今の日付と、0時からの分。1分ごとに読み直す(タイムラインの今の時刻の線。日表示と週表示 #711 で使う)。
 * 日付も一緒に持つので、0時を過ぎると線は次の日の列へ移る。描く前(サーバー)は null
 */
export function useNow(): { date: string; min: number } | null {
  const [now, setNow] = useState<{ date: string; min: number } | null>(null);
  useEffect(() => {
    const tick = () => {
      const d = new Date();
      setNow({ date: todayLocal(), min: d.getHours() * 60 + d.getMinutes() });
    };
    tick();
    const id = setInterval(tick, 60_000);
    return () => clearInterval(id);
  }, []);
  return now;
}

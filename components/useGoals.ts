"use client";

import { useEffect, useState } from "react";
import { dayOf } from "@/lib/todayThree";
import { weekLine } from "@/lib/milestoneRules";
import type { WeekView } from "@/lib/milestones";

/**
 * テーマごとの今年と今週の目標(#730)。テーマのページと頭の地図にも出す(#751 の B)。目標は人間の画面だけが読む。
 * 今週の目標は、そのテーマの計画の、今週に当たる節目(#1776)
 */
export interface Goals {
  year: Map<string, string>;
  week: Map<string, string>;
}
async function read<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(String(res.status));
  return (await res.json()) as T;
}
export function useGoals(): Goals | null {
  const [goals, setGoals] = useState<Goals | null>(null);
  useEffect(() => {
    // 今日やると同じく、朝4時で日を区切る
    const { date } = dayOf(new Date());
    void (async () => {
      try {
        const [y, w] = await Promise.all([read<{ goals: { category: string; text: string }[] }>(`/api/three/goals?kind=year&period=${date.slice(0, 4)}`), read<WeekView>("/api/milestones")]);
        const plans = [...w.top, ...w.moving];
        const week = new Map([...new Set(plans.flatMap((p) => (p.theme ? [p.theme] : [])))].map((t) => [t, weekLine(plans.filter((p) => p.theme === t))] as const).filter(([, line]) => line));
        setGoals({ year: new Map(y.goals.map((g) => [g.category, g.text])), week });
      } catch {
        // 読めない時は、目標の行を出さない(計画とタスクは、そのまま見られる)
      }
    })();
  }, []);
  return goals;
}

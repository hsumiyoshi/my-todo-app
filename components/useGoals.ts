"use client";

import { useEffect, useState } from "react";
import { dayOf, goalWeekOf } from "@/lib/todayThree";

/** テーマごとの今年と今週の目標(#730)。テーマのページにも出す(#751 の B)。目標は人間の画面だけが読む */
export interface Goals {
  year: Map<string, string>;
  week: Map<string, string>;
}
export function useGoals(): Goals | null {
  const [goals, setGoals] = useState<Goals | null>(null);
  useEffect(() => {
    // 今日の3つと同じく、朝4時で日を区切る
    const { date } = dayOf(new Date());
    const read = async (kind: "year" | "week", period: string) => {
      const res = await fetch(`/api/three/goals?kind=${kind}&period=${period}`);
      if (!res.ok) throw new Error(String(res.status));
      const j = (await res.json()) as { goals: { category: string; text: string }[] };
      return new Map(j.goals.map((g) => [g.category, g.text]));
    };
    void (async () => {
      try {
        const [year, week] = await Promise.all([read("year", date.slice(0, 4)), read("week", goalWeekOf(date))]);
        setGoals({ year, week });
      } catch {
        // 読めない時は、目標の行を出さない(計画とタスクは、そのまま見られる)
      }
    })();
  }, []);
  return goals;
}

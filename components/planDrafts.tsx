"use client";

import { useCallback, useRef, useState } from "react";
import { PLAN_DAYS, UNPLACED_LABELS, type MonthPlan, type MonthPlanUnplaced } from "@/lib/monthPlan";
import { getJson } from "./taskActions";
import type { ApiTask } from "./types";

/**
 * 1か月の下書き(#1228)を、タイムラインの日と週で読む。
 * 下書きは、見ている人の今日と今の時刻で組むので、画面の時計を渡す。タスクは変えない
 */

/** タスクが変わらなくても、この間が空いたら組み直す(今日の下書きは、今の時刻より前に置かないため) */
const PLAN_REFRESH_MS = 60_000;

const pad = (n: number) => String(n).padStart(2, "0");

async function fetchMonthPlan(): Promise<MonthPlan | null> {
  const now = new Date();
  const today = now.toLocaleDateString("sv-SE");
  try {
    const res = await fetch(`/api/plan?today=${today}&now=${pad(now.getHours())}:${pad(now.getMinutes())}&days=${PLAN_DAYS}`);
    if (!res.ok) return null;
    return (await res.json()) as MonthPlan;
  } catch {
    return null;
  }
}

/** タスクの一覧の印。変わった時だけ下書きを組み直す(15秒ごとの取り直しのたびに組まない。#456) */
export const tasksSig = (list: ApiTask[]) => list.map((t) => `${t.id}:${t.updatedAt}:${t.timeBlockStart ?? ""}`).join(",");

/**
 * 下書きを読む。refresh はタスクを読み直すたびに呼ぶ(一覧が変わったか、1分たった時だけ読む)。
 * drop は確定した下書きを、読み直す前に消す(置いた予定と下書きが重なって見えないように)
 */
export function useMonthPlan() {
  const [plan, setPlan] = useState<MonthPlan | null>(null);
  const sig = useRef<string | null>(null);
  const at = useRef(0);
  const seq = useRef(0);
  const refresh = useCallback((tasks: string) => {
    if (tasks === sig.current && Date.now() - at.current < PLAN_REFRESH_MS) return;
    sig.current = tasks;
    at.current = Date.now();
    const mine = ++seq.current;
    void fetchMonthPlan().then((p) => {
      if (p && mine === seq.current) setPlan(p);
    });
  }, []);
  const drop = useCallback((date: string, ids: string[]) => {
    sig.current = null;
    setPlan((p) => (p ? { ...p, drafts: p.drafts.filter((d) => !(d.date === date && ids.includes(d.taskId))) } : p));
  }, []);
  return { plan, refresh, drop };
}

/** 手元の一覧に無いタスクは、1件読む(下書きを開く・確定する時) */
export async function taskById(list: ApiTask[], id: string): Promise<ApiTask | null> {
  return list.find((t) => t.id === id) ?? ((await getJson(`/api/tasks/${id}`))?.task as ApiTask | undefined) ?? null;
}

/**
 * 1か月に入らない物(#1228)。未スケジュールの列とスマホの「置く物を選ぶ」の上に出す。押すとタスクを開く。
 * 入らない訳を添える(枠を広げるか、日付や見積もりを直すかを、人間が決められるように)
 */
export function PlanMisses({ items, onOpen }: { items: MonthPlanUnplaced[]; onOpen: (id: string) => void }) {
  const [open, setOpen] = useState(true);
  if (items.length === 0) return null;
  return (
    <div className="plan-miss" role="group" aria-label="1か月に入らない物">
      <button type="button" className="plan-miss-head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span aria-hidden>{open ? "▾" : "▸"}</span> 1か月に入らない物({items.length})
      </button>
      {open &&
        items.map((u) => (
          <button key={u.taskId} type="button" className="plan-miss-row" onClick={() => onOpen(u.taskId)}>
            <span className="plan-miss-title">
              {u.seq !== null && <span className="task-id">#{u.seq}</span>} {u.title}
            </span>
            <span className="plan-miss-why">{UNPLACED_LABELS[u.reason]}</span>
          </button>
        ))}
    </div>
  );
}

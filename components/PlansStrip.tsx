"use client";

import { useEffect, useState } from "react";
import { actorInfo } from "./types";
import { openTask } from "./taskActions";
import { DueChip } from "./RowParts";

export interface PlanStep {
  id: string;
  seq: number | null;
  title: string;
  step: number;
  status: string;
  assigneeType: string | null;
  assigneeId: string | null;
  claimedBy: string | null;
  dueDate: string | null;
}

export interface RunningPlan {
  id: string;
  seq: number | null;
  title: string;
  dueDate: string | null;
  total: number;
  done: number;
  next: PlanStep | null;
}

const OPEN_KEY = "todo:plans-open";

/** 次の段を誰がやるか。AIは呼び名、名指しの無いAIは「AI(誰でも)」、それ以外は自分 */
function whoOf(s: PlanStep): { label: string; ai: boolean } {
  if (s.assigneeType !== "ai") return { label: "自分", ai: false };
  const owner = s.assigneeId ?? (s.claimedBy?.startsWith("ai:") ? s.claimedBy.slice(3) : null);
  return { label: owner ? actorInfo(`ai:${owner}`).label : "AI(誰でも)", ai: true };
}

/**
 * ホームの「走っている計画」。計画 = サブタスクを持つタスク(#214)。
 * 今いくつの計画が走っていて、それぞれ次に何を誰がやるかだけを見せる。題名を押すと計画のタスク詳細(段の一覧)が開く
 */
export default function PlansStrip({ plans, today }: { plans: RunningPlan[]; today: string }) {
  // 畳んだかどうかを端末ごとに覚える(既定は開く)
  const [open, setOpen] = useState(true);
  useEffect(() => {
    try {
      if (localStorage.getItem(OPEN_KEY) === "0") setOpen(false);
    } catch {
      // ストレージ不可なら開いたまま
    }
  }, []);
  const toggle = () => {
    setOpen((v) => {
      try {
        localStorage.setItem(OPEN_KEY, v ? "0" : "1");
      } catch {
        // 覚えられなくても畳める
      }
      return !v;
    });
  };
  if (!plans.length) return null;
  return (
    <section className="plans-strip" aria-label="走っている計画">
      <button className="plans-strip-head" aria-expanded={open} onClick={toggle}>
        <span aria-hidden="true">{open ? "▾" : "▸"}</span> 走っている計画 <b>{plans.length}</b>
      </button>
      {open && (
        <ul className="plans-list">
          {plans.map((p) => {
            const who = p.next ? whoOf(p.next) : null;
            return (
              <li key={p.id} className="plan-row">
                <button className="plan-title" onClick={() => openTask(p.id)} title={`#${p.seq} を開く(段の一覧)`}>
                  {p.title}
                </button>
                <span className="plan-progress" title={`${p.total}段のうち${p.done}段が済み`}>
                  <span className="plan-bar" aria-hidden="true">
                    <span style={{ width: `${Math.round((p.done / p.total) * 100)}%` }} />
                  </span>
                  {p.done}/{p.total}
                </span>
                {p.next && (
                  <span className="plan-next">
                    次:{" "}
                    <button className="plan-next-title" onClick={() => openTask(p.next!.id)}>
                      {p.next.title}
                    </button>
                    ・<span className={who?.ai ? "plan-who-ai" : undefined}>{who?.label}</span>
                    {(p.next.dueDate ?? p.dueDate) && <> <DueChip date={(p.next.dueDate ?? p.dueDate)!} today={today} /></>}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

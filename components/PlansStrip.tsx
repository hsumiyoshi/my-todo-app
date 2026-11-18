"use client";

import Link from "next/link";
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
  blocked: boolean;
}

export interface RunningPlan {
  key: string;
  kind: "parent" | "label" | "deps";
  title: string;
  parentId: string | null;
  parentSeq: number | null;
  dueDate: string | null;
  total: number;
  done: number;
  next: PlanStep | null;
  steps: PlanStep[];
}

const OPEN_KEY = "todo:plans-open";

/** 次の段を誰がやるか。AIは呼び名、名指しの無いAIは「AI(誰でも)」、それ以外は自分 */
function whoOf(s: PlanStep): { label: string; ai: boolean } {
  if (s.assigneeType !== "ai") return { label: "自分", ai: false };
  const owner = s.assigneeId ?? (s.claimedBy?.startsWith("ai:") ? s.claimedBy.slice(3) : null);
  return { label: owner ? actorInfo(`ai:${owner}`).label : "AI(誰でも)", ai: true };
}

/** 段の題名から、計画の名前と同じ頭の【名前】を外す(一覧で同じ言葉が並ぶため) */
function stepTitle(plan: RunningPlan, s: PlanStep): string {
  return plan.kind === "label" ? s.title.replace(/^\s*【[^】]*】\s*/, "") : s.title;
}

const STATUS_MARK: Record<string, string> = { done: "✓", doing: "◐", waiting: "?", inbox: "·", backlog: "·", todo: "○" };

/**
 * ホームの「走っている計画」(#214 → #227)。計画は登録せず、今あるタスクから見つける
 * (親子・題名の頭の【名前】・前提のつながり。lib/plans.ts)。
 * 今いくつの計画が走っていて、それぞれ次に何を誰がやるかを見せる。題名を押すと段の一覧が開く
 */
export default function PlansStrip({ plans, today }: { plans: RunningPlan[]; today: string }) {
  // 畳んだかどうかを端末ごとに覚える(既定は開く)
  const [open, setOpen] = useState(true);
  const [expanded, setExpanded] = useState<string | null>(null);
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
      {/* テーマごとに、計画の目的・切り方・計画に入っていないタスクを見る(#736) */}
      <Link href="/themes" className="link-btn plans-strip-themes">
        テーマで見る
      </Link>
      {open && (
        <ul className="plans-list">
          {plans.map((p) => {
            const who = p.next ? whoOf(p.next) : null;
            const due = p.next?.dueDate ?? p.dueDate;
            const isOpen = expanded === p.key;
            return (
              <li key={p.key} className="plan-row">
                <button
                  className="plan-title"
                  aria-expanded={isOpen}
                  onClick={() => setExpanded(isOpen ? null : p.key)}
                  title="段の一覧を開く"
                >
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
                      {stepTitle(p, p.next)}
                    </button>
                    ・<span className={who?.ai ? "plan-who-ai" : undefined}>{who?.label}</span>
                    {due && (
                      <>
                        {" "}
                        <DueChip date={due} today={today} />
                      </>
                    )}
                  </span>
                )}
                {isOpen && (
                  <ol className="plan-steps">
                    {p.steps.map((s) => (
                      <li key={s.id} className={`plan-step ${s.status === "done" ? "done" : ""} ${p.next?.id === s.id ? "next" : ""}`}>
                        <span className="plan-step-mark" aria-hidden="true">
                          {STATUS_MARK[s.status] ?? "○"}
                        </span>
                        <button className="plan-step-title" onClick={() => openTask(s.id)}>
                          {stepTitle(p, s)}
                        </button>
                        {s.blocked && s.status !== "done" && <span className="plan-step-blocked">前提待ち</span>}
                        {s.status !== "done" && s.dueDate && <DueChip date={s.dueDate} today={today} />}
                      </li>
                    ))}
                    {p.parentId && (
                      <li className="plan-step">
                        <button className="plan-step-title" onClick={() => openTask(p.parentId!)}>
                          親タスク #{p.parentSeq} を開く
                        </button>
                      </li>
                    )}
                  </ol>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { fetchWithTimeout, jaError, openTask, showToast } from "./taskActions";
import { REFRESH_EVENT } from "./QuickAdd";
import { toggleChat } from "./ChatDock";
import { useSecretaryName } from "./secretaryName";
import { DueChip } from "./RowParts";
import { THREE_ADD_EVENT, whoOf, type ThreeAddDetail } from "./planNext";
import { PLAN_NEXT_REASON } from "@/lib/todayThree";
import { IDLE_WARN_DAYS, idleDays, idleLabel } from "@/lib/planNow";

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
  openPrereqs: string[];
  /** 誰の何を待って止まっているか(#1122 の C) */
  waitingOn?: "report" | "question" | "other" | null;
  waitingFor?: string | null;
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
  /** その次の段(#878) */
  after: PlanStep | null;
  steps: PlanStep[];
  /** 計画の現在地(#1122 の C): 止まっている段と、最後に動いた時刻 */
  stuck?: PlanStep[];
  lastMovedAt?: string | null;
  /** 今の詰まり(#1348)。lib/chief/view.ts の PlanChief */
  chief?: PlanChief;
}

/** 今の詰まり(#1348)。決める・外すのは人間だけ。アプリは候補を出し、解けたかだけを見る */
export interface PlanChief {
  bottleneck: {
    id: number;
    taskId: string;
    seq: number | null;
    title: string;
    dueDate: string | null;
    /** 人間の番のつつきの1行(「止まって 3日・資料が無い」) */
    nudge: string | null;
    /** まだ答えていない、秘書長の提案の札 */
    proposalId: number | null;
  } | null;
  candidate: { id: string; seq: number | null; title: string } | null;
  resolved: { seq: number | null; title: string } | null;
}

/** 今の詰まりを決める・外す(#1348)。人間の口。済んだら、計画を読み直す */
async function sendNeck(body: { action: "set" | "clear"; plan: string; task?: string }, done: string) {
  try {
    const res = await fetchWithTimeout("/api/chief/bottleneck", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = (await res.json().catch(() => null)) as { error?: string } | null;
    if (!res.ok) {
      showToast({ text: `できませんでした: ${jaError(data?.error ?? String(res.status))}`, tone: "error" });
      return;
    }
    showToast({ text: done });
    window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
  } catch {
    showToast({ text: "つながらないため送れませんでした。電波の良い所でもう一度押してください", tone: "error" });
  }
}

const seqTitle = (plan: RunningPlan, s: { seq: number | null; title: string }) => `${s.seq ? `#${s.seq} ` : ""}${stepTitle(plan, s)}`;

/**
 * 計画の現在地の頭に出す、今の詰まり(#1348)。「詰まり: #583 題名」と、人間の番のつつきの1行。
 * 詰まりが無い時は、1回押して決める候補。前の詰まりが解けた時は、その事を頭に書く
 */
function PlanNeck({ plan, today }: { plan: RunningPlan; today: string }) {
  const secretary = useSecretaryName();
  const c = plan.chief;
  if (!c) return null;
  const b = c.bottleneck;
  if (b) {
    return (
      <span className="plan-neck" data-neck={b.taskId}>
        詰まり:
        <button type="button" className="plan-next-title" onClick={() => openTask(b.taskId)}>
          {seqTitle(plan, b)}
        </button>
        {b.dueDate && <DueChip date={b.dueDate} today={today} />}
        {b.nudge && <span className="plan-neck-nudge">{b.nudge}</span>}
        {b.proposalId && (
          <button type="button" className="link-btn plan-neck-act" onClick={() => toggleChat(true)}>
            {secretary}の提案
          </button>
        )}
        <button type="button" className="link-btn plan-neck-act" onClick={() => void sendNeck({ action: "clear", plan: plan.key }, "今の詰まりを外しました")}>
          外す
        </button>
      </span>
    );
  }
  if (!c.candidate) return null;
  const cand = c.candidate;
  return (
    <span className="plan-neck cand" data-cand={cand.id}>
      {c.resolved && <span className="plan-neck-solved">{c.resolved.seq ? `#${c.resolved.seq}` : "前の詰まり"} は解けました。</span>}
      {c.resolved ? "次の候補:" : "詰まりの候補:"}
      <button type="button" className="plan-next-title" onClick={() => openTask(cand.id)}>
        {seqTitle(plan, cand)}
      </button>
      <button
        type="button"
        className="link-btn plan-neck-act"
        onClick={() => void sendNeck({ action: "set", plan: plan.key, task: cand.id }, "今の詰まりにしました")}
      >
        これが詰まり
      </button>
    </span>
  );
}

/** 止まっている訳(誰の何を待っているか) */
function waitLabel(s: PlanStep): string {
  if (s.waitingOn === "report") return "あなたの番: 報告";
  if (s.waitingOn === "question") return "あなたの番: 質問";
  return `${s.waitingFor ?? "ほかの人"}の返事待ち`;
}

/**
 * 計画の現在地(#1122 の C)。止まっている段(あなたの番を先に、2つまで)と、最後に動いた日。
 * 人間は「間が開くと状況忘れちゃう」と書いた。「次」だけでは、どこで止まっていて、どれだけ動いていないかが分からなかった
 */
function PlanNow({ plan, today }: { plan: RunningPlan; today: string }) {
  const stuck = plan.stuck ?? [];
  const neck = !!(plan.chief?.bottleneck || plan.chief?.candidate);
  if (!stuck.length && !plan.lastMovedAt && !neck) return null;
  const days = plan.lastMovedAt ? idleDays(plan.lastMovedAt) : null;
  return (
    <span className="plan-now">
      <PlanNeck plan={plan} today={today} />
      {stuck.length > 0 && (
        <span className="plan-stuck">
          止まっている所:
          {stuck.slice(0, 2).map((s) => (
            <span key={s.id} className={`plan-stuck-item ${s.waitingOn === "other" ? "other" : "yours"}`}>
              <button type="button" className="plan-next-title" onClick={() => openTask(s.id)}>
                {stepTitle(plan, s)}
              </button>
              ({waitLabel(s)})
            </span>
          ))}
          {stuck.length > 2 && <span className="plan-stuck-more">ほか {stuck.length - 2}</span>}
        </span>
      )}
      {days !== null && (
        <span className={`plan-moved ${days >= IDLE_WARN_DAYS ? "idle" : ""}`} title={plan.lastMovedAt ?? undefined}>
          最後に動いた: {idleLabel(days)}
        </span>
      )}
    </span>
  );
}

const OPEN_KEY = "todo:plans-open";


/** 段の題名から、計画の名前と同じ頭の【名前】を外す(一覧で同じ言葉が並ぶため) */
function stepTitle(plan: RunningPlan, s: { title: string }): string {
  return plan.kind === "label" ? s.title.replace(/^\s*【[^】]*】\s*/, "") : s.title;
}

const STATUS_MARK: Record<string, string> = { done: "✓", doing: "◐", waiting: "?", inbox: "·", backlog: "·", todo: "○" };

/** はじめに出す計画の数(#878)。今日の3つのすぐ下に置くので、スマホで長くならないよう、残りはたたむ */
export const PLANS_SHOWN = 3;

/** 自分が今すぐ始められる段か(「今日に入れる」を出す) */
const startable = (s: PlanStep) => !s.blocked && s.assigneeType !== "ai" && (s.status === "todo" || s.status === "doing");

/** 次の段を、今日の3つへ入れる(#878)。今日の3つが受け取り、決める前は案に、決めた後は3つに入れる */
function addToday(plan: RunningPlan, s: PlanStep) {
  const detail: ThreeAddDetail = { pick: { taskId: s.id, title: s.title, reason: PLAN_NEXT_REASON, category: null, goal: false } };
  window.dispatchEvent(new CustomEvent(THREE_ADD_EVENT, { detail }));
  if (detail.evening) showToast({ text: "夜は今日をしめる時間です。明日の朝の案に「計画の次の段」として出ます" });
  else if (!detail.handled) showToast({ text: `今日の3つを読み込めませんでした。少し待ってから、もう一度押してください(${plan.title})`, tone: "error" });
}

/** 1つの段の1行(次・その次)。題名を押すと開く。誰がやるか・締切 */
function StepLine({ label, plan, s, today, add }: { label: string; plan: RunningPlan; s: PlanStep; today: string; add?: boolean }) {
  const who = whoOf(s);
  return (
    <span className={`plan-next ${label === "その次" ? "after" : ""}`}>
      {label}:{" "}
      <button className="plan-next-title" onClick={() => openTask(s.id)}>
        {stepTitle(plan, s)}
      </button>
      ・<span className={who.ai ? "plan-who-ai" : undefined}>{who.label}</span>
      {s.blocked && <span className="plan-step-blocked">前提待ち</span>}
      {s.dueDate && (
        <>
          {" "}
          <DueChip date={s.dueDate} today={today} />
        </>
      )}
      {add && (
        <button type="button" className="link-btn plan-add-today" onClick={() => addToday(plan, s)}>
          今日に入れる
        </button>
      )}
    </span>
  );
}

/**
 * ホームの「走っている計画」(#214 → #227)。計画は登録せず、今あるタスクから見つける
 * (親子・題名の頭の【名前】・前提のつながり。lib/plans.ts)。
 * 今いくつの計画が走っていて、それぞれ次に何を誰がやるかを見せる。題名を押すと段の一覧が開く
 */
export default function PlansStrip({ plans, today }: { plans: RunningPlan[]; today: string }) {
  // 畳んだかどうかを端末ごとに覚える(既定は開く)
  const [open, setOpen] = useState(true);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [all, setAll] = useState(false);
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
          {(all ? plans : plans.slice(0, PLANS_SHOWN)).map((p) => {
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
                {p.next && <StepLine label="次" plan={p} s={p.next} today={today} add={startable(p.next)} />}
                {p.after && <StepLine label="その次" plan={p} s={p.after} today={today} />}
                <PlanNow plan={p} today={today} />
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
                        {/* 候補のほかの段も、今の詰まりに決められる(#1348)。人間だけ */}
                        {s.status !== "done" && s.status !== "archived" && p.chief && p.chief.bottleneck?.taskId !== s.id && (
                          <button
                            type="button"
                            className="link-btn plan-step-neck"
                            onClick={() => void sendNeck({ action: "set", plan: p.key, task: s.id }, "今の詰まりにしました")}
                          >
                            詰まりにする
                          </button>
                        )}
                        {p.chief?.bottleneck?.taskId === s.id && <span className="plan-step-neck-mark">今の詰まり</span>}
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
          {plans.length > PLANS_SHOWN && (
            <li className="plan-row plan-more">
              <button type="button" className="link-btn" aria-expanded={all} onClick={() => setAll((v) => !v)}>
                {all ? "たたむ" : `ほかの計画 ${plans.length - PLANS_SHOWN}件を見る`}
              </button>
            </li>
          )}
        </ul>
      )}
    </section>
  );
}

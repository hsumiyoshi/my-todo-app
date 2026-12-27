"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { fetchWithTimeout, jaError, openTask, showToast } from "./taskActions";
import { REFRESH_EVENT } from "./QuickAdd";
import { toggleChat } from "./ChatDock";
import { useSecretaryName } from "./secretaryName";
import { DueChip } from "./RowParts";
import { whoOf } from "./planNext";
import { markToday } from "./todayData";
import { afterOf, idleTag, moreYours, nowStep, nudgeExtra, reportLine, turnOf, waitAfter } from "./planCard";
import { planDisplayName } from "@/lib/planNoteFields";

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
  waitingOn?: "report" | "question" | "other" | "morning" | null;
  waitingFor?: string | null;
  /** 報告待ちの時の、報告した時刻と AI(#1524。カードに「事業AI が今日報告」と出す) */
  reportedAt?: string | null;
  reportedBy?: string | null;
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
  /** 計画のテーマ(#1483)。/api/plans が添える。どのテーマにも入らなければ null */
  theme?: string | null;
  /** 人間・AI が付けた計画の名前(#1501)。/api/plans が添える。無ければ、タスクから見つけた名前(title)を出す */
  name?: string | null;
}

/** 今の詰まり(#1348)。決める・外すのは人間だけ。アプリは候補を出し、解けたかだけを見る */
export interface PlanChief {
  bottleneck: {
    id: number;
    taskId: string;
    seq: number | null;
    title: string;
    dueDate: string | null;
    /** 詰まりの段の様子(#1524。段の一覧に無い時、カードの頭の札をこれで決める) */
    status?: string;
    assigneeType?: string | null;
    assigneeId?: string | null;
    claimedBy?: string | null;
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

/** 段の題名から、計画の名前と同じ頭の【名前】を外す(一覧で同じ言葉が並ぶため) */
function stepTitle(plan: RunningPlan, s: { title: string }): string {
  return plan.kind === "label" ? s.title.replace(/^\s*【[^】]*】\s*/, "") : s.title;
}

const OPEN_KEY = "todo:plans-open";

const STATUS_MARK: Record<string, string> = { done: "✓", doing: "◐", waiting: "?", inbox: "·", backlog: "·", todo: "○" };

/** はじめに出す計画の数(#878)。今日やるのすぐ下に置くので、スマホで長くならないよう、残りはたたむ */
export const PLANS_SHOWN = 3;

/** 自分が今すぐ始められる段か(「今日やる」を出す) */
const startable = (s: PlanStep) => !s.blocked && s.assigneeType !== "ai" && (s.status === "todo" || s.status === "doing");

/** 次の段を、今日やるへ上げる(#878 → #1477。前は今日の3つへ入れた) */
async function addToday(plan: RunningPlan, s: PlanStep) {
  if (await markToday(s.id, true)) showToast({ text: `今日やるに上げました(${stepTitle(plan, s)})` });
}

/**
 * 今の1件(#1524)。頭の札で誰の番かを書き、題名を1行で出す。下の行に、締切・報告した AI・足りない物・今日やるを並べる。
 * 赤は「N日 動きなし」の1か所だけ。今の詰まり(#1348)は、題名の横の「詰まり」の印で分かる
 */
function PlanCur({ plan, today, onOpenSteps }: { plan: RunningPlan; today: string; onOpenSteps: () => void }) {
  const secretary = useSecretaryName();
  const cur = nowStep(plan);
  const idle = idleTag(plan.lastMovedAt);
  if (!cur) {
    return idle ? (
      <span className="plan-cur">
        <span className={`plan-idle ${idle.warn ? "warn" : ""}`}>{idle.text}</span>
      </span>
    ) : null;
  }
  const { step: s, neck } = cur;
  const turn = turnOf(plan, s);
  const b = neck ? plan.chief?.bottleneck ?? null : null;
  const reported = reportLine(s);
  const lack = nudgeExtra(b?.nudge);
  const more = moreYours(plan, s.id);
  const add = startable(s as PlanStep);
  const hasMeta = !!(reported || s.dueDate || lack || b?.proposalId || add || more);
  return (
    <span className="plan-cur" data-now={s.id}>
      <span className={`plan-turn ${turn.tone}`}>{turn.text}</span>
      {idle && (
        <span className={`plan-idle ${idle.warn ? "warn" : ""}`} title={plan.lastMovedAt ? `最後に動いた: ${plan.lastMovedAt}` : undefined}>
          {idle.text}
        </span>
      )}
      <span className="plan-cur-line">
        <button type="button" className="plan-next-title plan-cur-title" onClick={() => openTask(s.id)}>
          {stepTitle(plan, s)}
        </button>
        {neck && <span className="plan-neck-mark">詰まり</span>}
      </span>
      {hasMeta && (
        <span className="plan-meta">
          {reported && <span className="plan-reported">{reported}</span>}
          {s.dueDate && <DueChip date={s.dueDate} today={today} />}
          {lack && <span className="plan-lack">{lack}</span>}
          {b?.proposalId && (
            <button type="button" className="link-btn plan-meta-act" onClick={() => toggleChat(true)}>
              {secretary}の提案
            </button>
          )}
          {add && (
            <button type="button" className="link-btn plan-add-today" onClick={() => void addToday(plan, s as PlanStep)}>
              ⚑ 今日やる
            </button>
          )}
          {more > 0 && (
            <button type="button" className="link-btn plan-meta-act plan-more-yours" onClick={onOpenSteps}>
              ほかに あなたの番 {more}件
            </button>
          )}
        </span>
      )}
    </span>
  );
}

/** その次の1行(#878 → #1524)。前提を待つ時は「(1-4 の後)」と、何の後かを書く。AI の段だけ、誰がやるかを添える */
function AfterLine({ plan, s }: { plan: RunningPlan; s: PlanStep }) {
  const who = whoOf(s);
  const pre = s.blocked ? waitAfter(plan, s) : null;
  return (
    <span className="plan-next after">
      その次:{" "}
      <button type="button" className="plan-next-title" onClick={() => openTask(s.id)}>
        {stepTitle(plan, s)}
      </button>
      {pre && <span className="plan-after-pre">({pre} の後)</span>}
      {who.ai && (
        <>
          ・<span className="plan-who-ai">{who.label}</span>
        </>
      )}
    </span>
  );
}

/**
 * 段の一覧(計画の名前を押すと開く)。止まっている段には誰の番かを、前提を待つ段には何の後かを書く。
 * 今の詰まりを決める・外す(#1348。人間だけ)は、#1524 でカードからここへ移した。詰まりの候補には印を付ける
 */
function PlanSteps({ p, today }: { p: RunningPlan; today: string }) {
  const c = p.chief;
  const b = c?.bottleneck ?? null;
  const clear = () => void sendNeck({ action: "clear", plan: p.key }, "今の詰まりを外しました");
  const inSteps = !!b && p.steps.some((s) => s.id === b.taskId);
  return (
    <ol className="plan-steps">
      {c?.resolved && (
        <li className="plan-step plan-step-note">{c.resolved.seq ? `前の詰まり #${c.resolved.seq}` : "前の詰まり"} は解けました</li>
      )}
      {b && !inSteps && (
        <li className="plan-step">
          <span className="plan-step-neck-mark">今の詰まり</span>
          <button className="plan-step-title" onClick={() => openTask(b.taskId)}>
            {b.seq ? `#${b.seq} ` : ""}
            {stepTitle(p, b)}
          </button>
          <button type="button" className="link-btn plan-step-neck" onClick={clear}>
            外す
          </button>
        </li>
      )}
      {p.steps.map((s) => {
        const open = s.status !== "done" && s.status !== "archived";
        const pre = open && s.blocked ? waitAfter(p, s) : null;
        const turn = open && s.waitingOn ? turnOf(p, s) : null;
        return (
          <li key={s.id} className={`plan-step ${s.status === "done" ? "done" : ""} ${p.next?.id === s.id ? "next" : ""}`}>
            <span className="plan-step-mark" aria-hidden="true">
              {STATUS_MARK[s.status] ?? "○"}
            </span>
            <button className="plan-step-title" onClick={() => openTask(s.id)}>
              {stepTitle(p, s)}
            </button>
            {pre && <span className="plan-step-blocked">({pre} の後)</span>}
            {turn && <span className={`plan-step-turn ${turn.tone}`}>{turn.text}</span>}
            {open && s.dueDate && <DueChip date={s.dueDate} today={today} />}
            {c?.candidate?.id === s.id && <span className="plan-step-cand">詰まりの候補</span>}
            {b?.taskId === s.id ? (
              <>
                <span className="plan-step-neck-mark">今の詰まり</span>
                <button type="button" className="link-btn plan-step-neck" onClick={clear}>
                  外す
                </button>
              </>
            ) : (
              // 候補のほかの段も、今の詰まりに決められる(#1348)。人間だけ
              open &&
              c && (
                <button
                  type="button"
                  className="link-btn plan-step-neck"
                  onClick={() => void sendNeck({ action: "set", plan: p.key, task: s.id }, "今の詰まりにしました")}
                >
                  詰まりにする
                </button>
              )
            )}
          </li>
        );
      })}
      {p.parentId && (
        <li className="plan-step">
          <button className="plan-step-title" onClick={() => openTask(p.parentId!)}>
            親タスク #{p.parentSeq} を開く
          </button>
        </li>
      )}
    </ol>
  );
}

/**
 * 計画のカード(#878・#1122 の C・#1348 → #1524)。題名を押すと段の一覧が開く。
 * 1枚に出すのは「今の1件」と「その次」だけで、同じタスクは1回だけ出す(決まりは components/planCard.ts)。
 * ホームでは、目標の欄のテーマの行の下に入る(#1483 の D)。走っている計画の欄(PlansStrip)でも使う
 */
export function PlanRow({ p, today, isOpen, onToggle }: { p: RunningPlan; today: string; isOpen: boolean; onToggle: () => void }) {
  const now = nowStep(p)?.step ?? null;
  const after = afterOf(p, now) as PlanStep | null;
  return (
    <li className="plan-row" data-plan={p.key}>
      <button
        className="plan-title"
        aria-expanded={isOpen}
        onClick={onToggle}
        title={p.name ? `段の一覧を開く(段の題名では ${p.kind === "label" ? `【${p.title}】` : p.title})` : "段の一覧を開く"}
      >
        {planDisplayName(p, p, false)}
      </button>
      <span className="plan-progress" title={`${p.total}段のうち${p.done}段が済み`}>
        <span className="plan-bar" aria-hidden="true">
          <span style={{ width: `${Math.round((p.done / p.total) * 100)}%` }} />
        </span>
        {p.done}/{p.total}
      </span>
      <PlanCur plan={p} today={today} onOpenSteps={() => !isOpen && onToggle()} />
      {after && <AfterLine plan={p} s={after} />}
      {isOpen && <PlanSteps p={p} today={today} />}
    </li>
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
        頭の地図で見る
      </Link>
      {open && (
        <ul className="plans-list">
          {(all ? plans : plans.slice(0, PLANS_SHOWN)).map((p) => {
            const isOpen = expanded === p.key;
            return <PlanRow key={p.key} p={p} today={today} isOpen={isOpen} onToggle={() => setExpanded(isOpen ? null : p.key)} />;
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

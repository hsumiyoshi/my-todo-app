"use client";

import { isWaitingOn } from "@/lib/place";
import { hasSpan, inSpan, spanLabel } from "@/lib/span";
import { useEffect, useState } from "react";
import CopyButton from "./CopyButton";
import PriorityChip from "./PriorityChip";
import StatusPicker from "./StatusPicker";
import { completeWithUndo, moveStatus, openTask, patchTask } from "./taskActions";
import { fmtLong, fmtShort } from "./dates";
import { PRIORITY_COLORS, type ApiTask } from "./types";
import { PHONE_MQ } from "./phone";

/**
 * 狭い画面・タッチ端末の行。行頭は ○ と #番号 だけにし、タイトルの書き出しを左に寄せる。
 * 優先度は2段目(メタ)へ、コピーは詳細の見出しから行う
 */
export function useCompactRow(): boolean {
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(`(pointer: coarse), ${PHONE_MQ}`);
    const update = () => setCompact(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return compact;
}

/** 行の先頭(ホームと一覧で共通): ○ → [優先度 → コピー] → #番号 */
export function RowLead({
  task,
  compact,
  onReschedule,
}: {
  task: ApiTask;
  compact: boolean;
  onReschedule: (date: string) => void;
}) {
  return (
    <>
      <StatusPicker
        status={task.status}
        onChange={(next) => (next === "done" ? completeWithUndo(task) : moveStatus(task, next))}
        onWaitFor={(who) => moveStatus(task, "waiting_ext", who)}
        waitingFor={isWaitingOn(task) ? task.waitingFor : null}
        onQuickDone={() => completeWithUndo(task)}
        sheetTitle={`#${task.seq} ${task.title}`}
        onReschedule={onReschedule}
      />
      {!compact && (
        <>
          <PriorityChip priority={task.priority} onChange={(next) => patchTask(task.id, { priority: next }, { label: `#${task.seq} の優先度` })} />
          <CopyButton text={`#${task.seq} ${task.title}`} title="ID+タスク名をコピー" />
        </>
      )}
      {task.seq !== null && <span className="task-id">#{task.seq}</span>}
    </>
  );
}

/** 狭い画面では優先度を2段目の先頭に表示だけする(押し間違いで外れないように操作は詳細で) */
export function RowPrio({ task, compact }: { task: ApiTask; compact: boolean }) {
  if (!compact || task.priority === null || !(task.priority in PRIORITY_COLORS)) return null;
  return (
    <span className="prio-chip" style={{ color: PRIORITY_COLORS[task.priority], borderColor: "currentColor" }}>
      P{task.priority}
    </span>
  );
}

/**
 * サブタスクの親(計画)と、その中の何段目か。題名は長いと省略し、全文はツールチップに回す(行を3段にしない)。
 * 計画の中のどこにいるかを一覧から分かるようにする(#214)
 */
/** 写真の取り込み(#239)から作ったタスクの札。押すと元の写真の取り込みを開く */
export function SourceRef({ task }: { task: ApiTask }) {
  if (task.sourceSeq == null || !task.sourceTaskId) return null;
  const sourceId = task.sourceTaskId;
  return (
    <span
      className="source-ref"
      role="button"
      tabIndex={0}
      title="写真から作ったタスク。押すと元の写真を開く"
      onClick={(e) => {
        e.stopPropagation();
        openTask(sourceId);
      }}
      onKeyDown={(e) => {
        if (e.key !== "Enter") return;
        e.stopPropagation();
        openTask(sourceId);
      }}
    >
      写真 #{task.sourceSeq}
    </span>
  );
}

export function ParentRef({ task }: { task: ApiTask }) {
  if (task.parentSeq == null) return null;
  const pos = task.parentTotal ? ` ${task.parentStep}/${task.parentTotal}` : "";
  return (
    <span className="parent-ref" title={`計画 #${task.parentSeq} ${task.parentTitle ?? ""}${pos ? ` の${task.parentStep}段目(全${task.parentTotal}段)` : ""}`}>
      {" "}↳ <span className="parent-ref-title">{task.parentTitle ?? `#${task.parentSeq}`}</span>
      {pos}
    </span>
  );
}

/**
 * 予定日(やる日)。過ぎていれば「持ち越し」として橙。
 * 全画面で同じ形・色・書式にする(赤は締切超過だけに使う)
 */
export function SchedChip({ date, today, long, task }: { date: string; today: string; long?: boolean; task?: ApiTask }) {
  // 期間の印(#737)のある物は、期間の間は持ち越しにせず「期間 〜M/D・残りN日」と出す
  if (task && hasSpan(task) && inSpan(task, today)) {
    return (
      <span className="meta-date span-chip" title="期間(予定日から締切まで)。期間の間は持ち越しにしない">
        {spanLabel(task, today)}
      </span>
    );
  }
  const carried = date < today;
  return (
    <span
      className={`meta-date ${carried ? "carried" : ""}`}
      title={carried ? "予定日を過ぎて持ち越し中" : "予定日(やる日)"}
    >
      予定 {long ? fmtLong(date) : fmtShort(date)}
    </span>
  );
}

/** 締切(外部との約束)。過ぎていれば赤枠 */
export function DueChip({ date, today, long }: { date: string; today: string; long?: boolean }) {
  const overdue = date < today;
  return (
    <span
      className={`meta-date due-badge ${overdue ? "overdue" : ""}`}
      title={overdue ? "締切超過" : "締切(外部との約束)"}
    >
      締切 {long ? fmtLong(date) : fmtShort(date)}
      {overdue && long && "(超過)"}
    </span>
  );
}

/** 終わっていない前提がある時の印(「前提待ち #22」)。多い時は先頭2件と件数 */
export function BlockedChip({ task }: { task: ApiTask }) {
  const ids = task.blockedBy;
  if (!ids?.length) return null;
  const shown = ids.slice(0, 2).map((n) => `#${n}`).join(" ");
  return (
    <span className="chip chip-blocked" title={`前提が終わるまで着手できない: ${ids.map((n) => `#${n}`).join(" ")}`}>
      🔒 前提待ち {shown}
      {ids.length > 2 ? ` ほか${ids.length - 2}件` : ""}
    </span>
  );
}

/** AIが保つ要約の1行目を題の下に出す(「あとでよむ」の題では、一覧で中身が分からなかった) */
export function DigestLine({ task }: { task: ApiTask }) {
  const line = task.aiDigest?.split("\n")[0]?.trim();
  if (!line) return null;
  return (
    <span className="row-digest" title="AIの要約">
      {line}
    </span>
  );
}

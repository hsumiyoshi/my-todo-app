"use client";

import { useEffect, useState } from "react";
import { BASIS_LABELS, hintBasisText, type EstimateHint } from "@/lib/estimateHintRules";
import { getJson } from "./taskActions";
import type { ApiTask } from "./types";

/**
 * 見積りの案(#1539)。見積りが無く、まだ終わっていないタスクの窓に「見積りの案 30分 [付ける]」を出す。
 * 押した時だけ見積りの欄に入れる(窓の自動保存が送る)。押さなければ何も付かない。
 * AI が作った子タスクも、人間が窓を開いた時にここで付けられる
 */
export default function EstimateHintChip({
  task,
  estimateMin,
  onTake,
}: {
  task: ApiTask;
  /** 窓の見積りの欄(文字)。入っている間は案を出さない */
  estimateMin: string;
  onTake: (minutes: number) => void;
}) {
  const [hint, setHint] = useState<EstimateHint | null>(null);
  const [taken, setTaken] = useState<number | null>(null);
  const wants = task.estimateMin === null && task.status !== "done" && task.status !== "archived";
  // 別のタスクに替わったら、案と「付けました」を消す。
  // 付けた後(見積りが入って wants が外れた時)は消さない(押した直後に「付けました」が消えていた)
  useEffect(() => {
    setHint(null);
    setTaken(null);
  }, [task.id]);
  useEffect(() => {
    if (!wants) return;
    let live = true;
    void getJson(`/api/tasks/${task.id}/estimate-hint`).then((d) => {
      if (live) setHint((d?.hint ?? null) as EstimateHint | null);
    });
    return () => {
      live = false;
    };
  }, [task.id, wants]);

  if (taken !== null && estimateMin === String(taken)) {
    return (
      <span className="meta-chip estimate-hint taken" role="status">
        見積り {taken}分を付けました
      </span>
    );
  }
  if (!hint || estimateMin) return null;
  const samples = hint.samples.map((s) => `${s.seq ? `#${s.seq} ` : ""}${s.title}: ${s.minutes}分(${BASIS_LABELS[s.basis]})`).join("\n");
  return (
    <span className="meta-chip estimate-hint" title={samples || undefined}>
      見積りの案 <strong>{hint.minutes}分</strong>
      <button
        type="button"
        className="estimate-hint-take"
        onClick={() => {
          setTaken(hint.minutes);
          onTake(hint.minutes);
        }}
      >
        付ける
      </button>
      <span className="estimate-hint-why">{hintBasisText(hint)}</span>
    </span>
  );
}

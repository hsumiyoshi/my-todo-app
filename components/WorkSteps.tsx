"use client";

import { useEffect, useState } from "react";
import CopyButton from "./CopyButton";
import StepText from "./StepText";
import { STEPS_LABEL, stepsPlain } from "@/lib/stepRules";
import { nextStep, parseChecked, stepsKey } from "@/lib/workMode";

/**
 * 作業モード(#743)の手順。1行ずつ済みの印を押せる。次にやる行に色を付ける。
 * 済みの印は、その端末だけで覚える(タスクには書かない。人間が見本で決めた)。全部押すと「手順はすべて済みました」と出る
 */
export default function WorkSteps({ taskId, steps }: { taskId: string; steps: string[] }) {
  const [checked, setChecked] = useState<number[]>([]);
  useEffect(() => {
    try {
      setChecked(parseChecked(localStorage.getItem(stepsKey(taskId)), steps.length));
    } catch {
      setChecked([]);
    }
  }, [taskId, steps.length]);
  const toggle = (i: number) => {
    setChecked((cur) => {
      const next = cur.includes(i) ? cur.filter((x) => x !== i) : [...cur, i].sort((a, b) => a - b);
      try {
        if (next.length) localStorage.setItem(stepsKey(taskId), JSON.stringify(next));
        else localStorage.removeItem(stepsKey(taskId));
      } catch {
        // 覚えられない時も、この画面の中では印を付けられる
      }
      return next;
    });
  };
  const next = nextStep(checked, steps.length);
  return (
    <div className="task-steps work-steps" aria-label={STEPS_LABEL}>
      <div className="task-steps-head">
        <span className="task-steps-label">{STEPS_LABEL}</span>
        <span className="work-steps-count">
          済み {checked.length} / {steps.length}
        </span>
        <CopyButton text={stepsPlain(steps)} title="手順をコピー" />
      </div>
      <ol>
        {steps.map((step, i) => {
          const done = checked.includes(i);
          return (
            <li key={i} className={`work-step ${done ? "done" : ""} ${next === i ? "next" : ""}`}>
              <button
                type="button"
                className="work-step-check"
                role="checkbox"
                aria-checked={done}
                aria-label={`${i + 1}行目を${done ? "まだにする" : "済みにする"}`}
                onClick={() => toggle(i)}
              >
                {done ? "✓" : i + 1}
              </button>
              <span className="work-step-text">
                <StepText text={step} />
              </span>
            </li>
          );
        })}
      </ol>
      {next === null && steps.length > 0 && (
        <p className="work-steps-done" role="status">
          手順はすべて済みました
        </p>
      )}
    </div>
  );
}

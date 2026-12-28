import React from "react";
import { isTodayOn, todayNoOf } from "@/lib/todayMarkRules";
import { isAutoMark } from "@/lib/dailyMarkRules";
import type { ApiTask } from "./types";

/**
 * 「今日やる」の旗が付いている印(#1784)。AI の画面の行に添える。旗の無い物と、前の日の旗には出さない。
 * 色と点線は旗のボタン(TodayFlag)に、番号の丸はタイムライン(TodayNoBadge)にそろえる。
 * 見るだけの印で、押しても旗は変わらない(人間が頼んだのは、付いているかが分かる所まで)。
 * label: 言葉も出す(見出しの下の行)。1行に詰める一覧では、題名を狭めないよう記号と番号だけにする
 */
export default function TodaySign({ task, day, label = false }: { task: Pick<ApiTask, "todayOn" | "todayNo" | "todayBy">; day: string; label?: boolean }) {
  if (!isTodayOn(task, day)) return null;
  const no = todayNoOf(task, day);
  const auto = isAutoMark(task);
  const word = auto ? "今日やる(自動)" : "今日やる";
  const name = no === null ? word : `${word}の${no}番`;
  return (
    <span className={`today-sign${auto ? " auto" : ""}`} role="img" aria-label={name} title={name}>
      <span aria-hidden="true">⚑</span>
      {label && <span aria-hidden="true">{word}</span>}
      {no !== null && (
        <span className="rail-today-no" aria-hidden="true">
          {no}
        </span>
      )}
    </span>
  );
}

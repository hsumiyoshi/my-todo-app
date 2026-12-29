"use client";

/**
 * 「最後に動いた」(#1831)。一覧の行の「12分前・事業AI」と、詳細の上の1行。
 * 数えるのは、人間か AI がタスクの中身を変えた時だけ(決まりは lib/moved.ts)
 */
import React from "react";
import { useSecretaryName } from "./secretaryName";
import { actorInfo } from "./types";
import { fullWhen, shortWhen, stamp } from "./when";

export interface MovedTask {
  movedAt?: string | null;
  movedBy?: string | null;
  movedWhat?: string | null;
}

/** 一覧の行の、いちばん後ろに小さく出す */
export function MovedAt({ task }: { task: MovedTask }) {
  const secretary = useSecretaryName();
  if (!task.movedAt || !task.movedBy) return null;
  const who = actorInfo(task.movedBy, secretary).label;
  return (
    <span className="moved-at" title={`最後に動いた: ${stamp(task.movedAt)} ${who}(${task.movedWhat ?? ""})`}>
      <span className="moved-when">{shortWhen(task.movedAt)}・</span>
      <span className="moved-who">{who}</span>
    </span>
  );
}

/** 詳細の上の1行。正確な日時・だれが・何を */
export function MovedLine({ task }: { task: MovedTask }) {
  const secretary = useSecretaryName();
  if (!task.movedAt || !task.movedBy) return null;
  return (
    <p className="moved-line">
      最後に動いた: {fullWhen(task.movedAt)}・{actorInfo(task.movedBy, secretary).label}
      {task.movedWhat && `(${task.movedWhat})`}
    </p>
  );
}

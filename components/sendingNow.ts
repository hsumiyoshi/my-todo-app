"use client";

import { useSyncExternalStore } from "react";

/**
 * 添えた物のあるコメントを、送っている間の印(#1794)。動画は何十秒もかかるので、その間にタスクを閉じて開き直す事がある。
 * 画面(TaskDetail)の中に持つと、開き直した画面は送っている事を知らず、同じ文をもう一度送れた。
 * 書きかけの下書きも、前の画面が送り終えた時に消していた
 */
export interface Sending {
  /** 大きい物の、送れた割合(%)。写真や PDF だけの時は null */
  ratio: number | null;
  /** 返事が切れたので、届いたかを確かめている */
  checking?: boolean;
}

const now = new Map<string, Sending>();
const watchers = new Set<() => void>();
const warn = (e: BeforeUnloadEvent) => e.preventDefault();

export function setSending(taskId: string, next: Sending | null): void {
  if (next) now.set(taskId, next);
  else now.delete(taskId);
  // 大きい物を送っている間は、アプリを閉じる前に確かめる(タスクを閉じていても)
  if ([...now.values()].some((s) => s.ratio !== null)) window.addEventListener("beforeunload", warn);
  else window.removeEventListener("beforeunload", warn);
  watchers.forEach((w) => w());
}

/** そのタスクへ、添えた物を送っているか(どの画面からでも) */
export const isSending = (taskId: string): boolean => now.has(taskId);

const watch = (w: () => void) => {
  watchers.add(w);
  return () => void watchers.delete(w);
};

export function useSending(taskId: string): Sending | null {
  return useSyncExternalStore(watch, () => now.get(taskId) ?? null, () => null);
}

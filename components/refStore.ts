"use client";

// 文の中のタスクの番号に添える、今の題名と状態の覚え(#1753)。
// 画面に出た番号を少しの間ためて、1回でまとめて引く(番号ごとに引くと、長い報告で何十回も呼ぶ)
import { useEffect, useSyncExternalStore } from "react";
import type { RefInfo } from "@/lib/refState";
import { REFRESH_EVENT } from "./QuickAdd";
import { fetchWithTimeout } from "./taskActions";

/** 引いた物。null は、その番号のタスクが無い印 */
const known = new Map<number, { info: RefInfo | null; at: number }>();
const wanted = new Set<number>();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | null = null;
/** この時間より古い物は、次に画面に出た時に引き直す */
const FRESH_MS = 60_000;
/** 1回に引く数(サーバーの上限と同じ) */
const BATCH = 200;

async function load() {
  timer = null;
  const seqs = [...wanted].slice(0, BATCH);
  for (const s of seqs) wanted.delete(s);
  if (seqs.length === 0) return;
  try {
    const res = await fetchWithTimeout(`/api/tasks/ref?ns=${seqs.join(",")}`);
    if (!res.ok) return;
    const { refs } = (await res.json()) as { refs: Record<string, RefInfo> };
    const at = Date.now();
    for (const s of seqs) known.set(s, { info: refs[String(s)] ?? null, at });
    for (const l of listeners) l();
  } catch {
    // 引けない時は、番号だけのまま(次に出た時に、もう一度引く)
  } finally {
    if (wanted.size > 0) later();
  }
}
const later = () => {
  timer ??= setTimeout(() => void load(), 30);
};
function want(seq: number) {
  const k = known.get(seq);
  if (k && Date.now() - k.at < FRESH_MS) return;
  wanted.add(seq);
  later();
}

const mounted = new Map<number, number>();
if (typeof window !== "undefined") {
  // タスクを動かした後は、出ている番号の題名と状態を引き直す
  window.addEventListener(REFRESH_EVENT, () => {
    for (const s of mounted.keys()) wanted.add(s);
    if (wanted.size > 0) later();
  });
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** 番号の、今の題名と状態。まだ引いていない・引けない時は undefined、無い番号は null */
export function useTaskRef(seq: number): RefInfo | null | undefined {
  const info = useSyncExternalStore(
    subscribe,
    () => known.get(seq)?.info,
    () => undefined
  );
  useEffect(() => {
    mounted.set(seq, (mounted.get(seq) ?? 0) + 1);
    want(seq);
    return () => {
      const n = (mounted.get(seq) ?? 1) - 1;
      if (n > 0) mounted.set(seq, n);
      else mounted.delete(seq);
    };
  }, [seq]);
  return info;
}

"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { showToast } from "./taskActions";
import ExternalLink from "./ExternalLink";

/** 逆引きリファレンスの型(サーバーの lib/reference.ts と同じ形) */
export interface RefItem {
  pattern: string;
  note: string;
  source?: string;
  url?: string;
  uses: number;
}
export interface RefScene {
  no: number;
  title: string;
  when?: string;
  items: RefItem[];
}

/** 当てた時の合図(開いている画面のすべてで回数を読み直す) */
const REF_EVENT = "todo:reference-changed";
let cache: RefScene[] | null = null;

/** 場面ごとの型。一度読めば使い回し、当てた時だけ読み直す */
export function useReference(): RefScene[] | null {
  const [scenes, setScenes] = useState<RefScene[] | null>(cache);
  const load = useCallback(() => {
    fetch("/api/reference")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { scenes?: RefScene[] } | null) => {
        if (!d?.scenes) return;
        cache = d.scenes;
        setScenes(d.scenes);
      })
      .catch(() => {
        // 読めなくても他の操作は困らない(型が出ないだけ)
      });
  }, []);
  useEffect(() => {
    if (!cache) load();
    window.addEventListener(REF_EVENT, load);
    return () => window.removeEventListener(REF_EVENT, load);
  }, [load]);
  return scenes;
}

/** 型を当てた記録を残す。タスクから当てた時は、そのタスクの履歴にも1行残る */
export async function applyPattern(scene: number, pattern: string, taskId?: string | null): Promise<boolean> {
  const res = await fetch("/api/reference/use", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ scene, pattern, taskId: taskId ?? null }),
  }).catch(() => null);
  if (!res?.ok) {
    showToast({ text: "当てた型を記録できませんでした", tone: "error" });
    return false;
  }
  showToast({ text: `当てた型を記録しました: ${pattern}` });
  window.dispatchEvent(new CustomEvent(REF_EVENT));
  return true;
}

const FOLD_KEY = "todo:ref-fold";
function readFolded(): number[] {
  try {
    return JSON.parse(localStorage.getItem(FOLD_KEY) ?? "[]") as number[];
  } catch {
    return [];
  }
}

/**
 * 節目に出す、その場面の型。押すと一言が開き、「当てる」で1行記録する。
 * 見出しを押すと畳める(畳んだ場面は端末ごとに覚える)
 */
export default function ReferenceHint({ scene, taskId, lead }: { scene: number; taskId?: string | null; lead?: string }) {
  const scenes = useReference();
  const [open, setOpen] = useState<string | null>(null);
  const [folded, setFolded] = useState(false);
  const [applied, setApplied] = useState<string | null>(null);
  useEffect(() => setFolded(readFolded().includes(scene)), [scene]);
  const sc = scenes?.find((s) => s.no === scene);
  if (!sc || sc.items.length === 0) return null;
  const toggleFold = () => {
    const next = !folded;
    setFolded(next);
    try {
      const list = readFolded().filter((n) => n !== scene);
      localStorage.setItem(FOLD_KEY, JSON.stringify(next ? [...list, scene] : list));
    } catch {
      // 覚えられなくても、今開いている間は畳める
    }
  };
  const item = sc.items.find((i) => i.pattern === open);
  return (
    <section className={`ref-hint ${folded ? "folded" : ""}`} aria-label={`場面${sc.no}: ${sc.title}の型`}>
      <button type="button" className="ref-hint-head" onClick={toggleFold} aria-expanded={!folded}>
        <span aria-hidden>🧭</span>
        <span className="ref-hint-title">
          {lead ?? `場面${sc.no}: ${sc.title}`}
        </span>
        <span className="ref-hint-chev" aria-hidden>
          {folded ? "▸" : "▾"}
        </span>
      </button>
      {!folded && (
        <>
          <div className="ref-hint-items">
            {sc.items.map((it) => (
              <button
                key={it.pattern}
                type="button"
                className={`ref-chip ${open === it.pattern ? "on" : ""} ${applied === it.pattern ? "applied" : ""}`}
                onClick={() => setOpen(open === it.pattern ? null : it.pattern)}
                title={it.note}
              >
                {it.pattern}
              </button>
            ))}
          </div>
          {item && (
            <div className="ref-hint-note">
              <p>{item.note}</p>
              <div className="ref-hint-actions">
                <span className="ref-hint-source">
                  {item.url ? (
                    <ExternalLink href={item.url} copy={false}>
                      {item.source ?? "出典"}
                    </ExternalLink>
                  ) : (
                    item.source
                  )}
                  {item.uses > 0 && ` ・ 当てた ${item.uses}回`}
                </span>
                <button
                  type="button"
                  className="btn small primary"
                  disabled={applied === item.pattern}
                  onClick={async () => {
                    if (await applyPattern(sc.no, item.pattern, taskId)) setApplied(item.pattern);
                  }}
                >
                  {applied === item.pattern ? "記録しました" : "この型を当てる"}
                </button>
              </div>
            </div>
          )}
          <Link className="ref-hint-more" href={`/reference#scene-${sc.no}`}>
            リファレンスを開く
          </Link>
        </>
      )}
    </section>
  );
}

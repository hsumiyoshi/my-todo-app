"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { showToast } from "./taskActions";
import ExternalLink from "./ExternalLink";

/** 逆引きリファレンスの型(サーバーの lib/reference.ts と同じ形) */
export interface RefItem {
  id: number;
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

/** 使った・直した時の合図(開いている画面のすべてで読み直す) */
const REF_EVENT = "todo:reference-changed";
/** 読み直した結果が届いた合図(同じ型を使う画面のすべてに配る) */
const REF_LOADED = "todo:reference-loaded";
let cache: RefScene[] | null = null;
let fetchedAt = 0;
let inflight: Promise<void> | null = null;

/** 型を読み直す。続けて呼ばれても1本にまとめ、5秒以内に読んだ物は使い回す(force で必ず読む) */
function refreshReference(force = false): Promise<void> {
  if (inflight) return inflight;
  if (!force && cache && Date.now() - fetchedAt < 5000) return Promise.resolve();
  inflight = fetch("/api/reference")
    .then((r) => (r.ok ? r.json() : null))
    .then((d: { scenes?: RefScene[] } | null) => {
      if (!d?.scenes) return;
      cache = d.scenes;
      fetchedAt = Date.now();
      window.dispatchEvent(new CustomEvent(REF_LOADED));
    })
    .catch(() => {
      // 読めなくても他の操作は困らない(型が出ないだけ)
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/**
 * 場面ごとの型。前に読んだ物をすぐ出し、画面を開いた時とアプリに戻った時に読み直す。
 * AIが set_reference で型を変えても、前は当てた時しか読み直さず、開いている間は古い型のままだった(#202)
 */
export function useReference(): RefScene[] | null {
  const [scenes, setScenes] = useState<RefScene[] | null>(cache);
  const sync = useCallback(() => setScenes(cache), []);
  useEffect(() => {
    void refreshReference();
    const changed = () => void refreshReference(true);
    const visible = () => {
      if (document.visibilityState === "visible") void refreshReference();
    };
    window.addEventListener(REF_LOADED, sync);
    window.addEventListener(REF_EVENT, changed);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.removeEventListener(REF_LOADED, sync);
      window.removeEventListener(REF_EVENT, changed);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [sync]);
  return scenes;
}

/** 型を使った記録を残す。タスクから使った時は、そのタスクの履歴にも1行残る */
export async function applyPattern(scene: number, pattern: string, taskId?: string | null): Promise<boolean> {
  const res = await fetch("/api/reference/use", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ scene, pattern, taskId: taskId ?? null }),
  }).catch(() => null);
  if (!res?.ok) {
    showToast({ text: "使った型を記録できませんでした", tone: "error" });
    return false;
  }
  showToast({ text: `使った型を記録しました: ${pattern}` });
  reloadReference();
  return true;
}

/** 型を直した・消した後に、開いている画面のすべてで読み直す */
export function reloadReference() {
  window.dispatchEvent(new CustomEvent(REF_EVENT));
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
 * 節目に出す、その場面の型。押すと一言が開き、「この型を使った」で1行記録する。
 * 見出しを押すと畳める(畳んだ場面は端末ごとに覚える)
 */
/**
 * tags を渡すと、頭の【日】【週】などがその中にある型と、頭に【】の無い型だけを出す
 * (場面9は計画の長さで型を分けており、朝のホームに週や長期の型まで並べると多すぎた)
 */
export function itemsFor(items: RefItem[], tags?: string[]): RefItem[] {
  if (!tags?.length) return items;
  return items.filter((it) => {
    const m = it.pattern.match(/^【([^】]+)】/);
    return !m || tags.includes(m[1]);
  });
}

export default function ReferenceHint({ scene, taskId, lead, tags }: { scene: number; taskId?: string | null; lead?: string; tags?: string[] }) {
  const scenes = useReference();
  const [open, setOpen] = useState<string | null>(null);
  const [folded, setFolded] = useState(false);
  const [applied, setApplied] = useState<string | null>(null);
  useEffect(() => setFolded(readFolded().includes(scene)), [scene]);
  const sc = scenes?.find((s) => s.no === scene);
  const items = sc ? itemsFor(sc.items, tags) : [];
  if (!sc || items.length === 0) return null;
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
  const item = items.find((i) => i.pattern === open);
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
            {items.map((it) => (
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
                  {item.uses > 0 && ` ・ 使った ${item.uses}回`}
                </span>
                <button
                  type="button"
                  className="btn small primary"
                  title="この仕事でこの型を使ったら押す。回数が残り、まだ使っていない型が分かる"
                  disabled={applied === item.pattern}
                  onClick={async () => {
                    if (await applyPattern(sc.no, item.pattern, taskId)) setApplied(item.pattern);
                  }}
                >
                  {applied === item.pattern ? "記録しました" : "この型を使った"}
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

"use client";

/**
 * 秘書の呼び名(#1371)。受付・秘書長・クローンを1人にまとめた「秘書」の名前を、画面のあちこち(サイドバー・右の列・
 * 丸いボタン・AI の画面・秘書の画面・札・カード)で同じに出す。人間は秘書の画面で変えられる。
 *
 * - 名前は1か所で持つ。読むのは、窓を開くボタンの数と同じ口(GET /api/clone/asks/count。components/chiefAsks.ts)
 * - 前に読んだ名前を端末に覚え、開いた時から出す(読み直すまで「秘書」と出て、名前が入れ替わるのを減らす)
 */
import { useEffect, useState } from "react";
import { ensureChiefAsksLoaded } from "./chiefAsks";

export const SECRETARY_DEFAULT = "秘書";
/** 名前が変わった知らせ */
const EVENT = "todo:secretary-name";
const STORE_KEY = "todo:secretary-name";
const g = globalThis as unknown as { __secretaryName?: string | null };

/** 今の名前(読む前は、端末に覚えた名前か「秘書」) */
export function currentSecretaryName(): string {
  if (g.__secretaryName) return g.__secretaryName;
  try {
    const v = typeof localStorage !== "undefined" ? localStorage.getItem(STORE_KEY) : null;
    if (v) g.__secretaryName = v;
  } catch {
    // 覚えられない端末では、読むまで「秘書」と出す
  }
  return g.__secretaryName ?? SECRETARY_DEFAULT;
}

/** 名前を置き換える(サーバーから読んだ時・人間が変えた時) */
export function setSecretaryName(name: string | null | undefined): void {
  const n = typeof name === "string" && name.trim() ? name : SECRETARY_DEFAULT;
  const before = currentSecretaryName();
  g.__secretaryName = n;
  try {
    if (n === SECRETARY_DEFAULT) localStorage.removeItem(STORE_KEY);
    else localStorage.setItem(STORE_KEY, n);
  } catch {
    // 覚えられなくても、その場は出せる
  }
  if (before !== n && typeof window !== "undefined") window.dispatchEvent(new CustomEvent(EVENT, { detail: { name: n } }));
}

/**
 * 秘書の呼び名。最初の描画は「秘書」にそろえ(サーバーの描画と合わせる)、描いた後に覚えた名前へ替える。
 * 読み直しは components/chiefAsks.ts がする(窓を開くボタンの数と同じ口)
 */
export function useSecretaryName(): string {
  const [name, setName] = useState(SECRETARY_DEFAULT);
  useEffect(() => {
    setName(currentSecretaryName());
    ensureChiefAsksLoaded();
    const on = (e: Event) => setName((e as CustomEvent<{ name: string }>).detail?.name ?? SECRETARY_DEFAULT);
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  return name;
}

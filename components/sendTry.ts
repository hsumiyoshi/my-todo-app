"use client";

/**
 * 1つの送りに付ける番号(#1794)。返事が切れて押し直した時に、同じ物を2つ作らない(受ける側は lib/sentOnce.ts)。
 * 画面(コメントの欄・頼む欄・秘書の窓)の中に持つと、閉じて開き直した時に別の番号になるので、ここに持つ
 */
interface Try {
  id: string;
  /** 中身を直して送り直した回数 */
  round: number;
  /** 送った中身のしるし */
  sig: string;
  /** 前の送りが、届いたか分からないまま */
  open: boolean;
  /** 初めに送った時刻 */
  at: number;
}

const tries = new Map<string, Try>();

export function newClientId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
}

/** 送る時に呼ぶ。前の送りが終わっていなければ同じ番号を使い、中身が変わっていれば回数を増やす */
export function tryFor(key: string, sig: string): Try {
  let t = tries.get(key);
  if (!t) tries.set(key, (t = { id: newClientId(), round: 0, sig, open: false, at: Date.now() }));
  if (t.sig !== sig) {
    t.sig = sig;
    t.round += 1;
  }
  return t;
}

export const sendIdOf = (t: Try): string => `${t.id}.${t.round}`;
/** 前の送りが、届いたか分からないまま残っている */
export const isOpen = (key: string): boolean => !!tries.get(key)?.open;
/** 届いた。次の送りは、新しい番号にする */
export const closeTry = (key: string): void => void tries.delete(key);

/** 選んだファイルのしるし。選び直しても、同じ物なら同じ字になる */
export const fileSig = (f: File): string => `${f.name}/${f.size}/${f.lastModified}`;

/** サーバーが断った時の文。届いているので、同じ物を送り直しても変わらない。ほか(電波・打ち切り・途中の機械の断り)は、届いたか分からない */
export class SendRefused extends Error {}

export interface Already extends Record<string, unknown> {
  already?: true;
  same?: boolean;
}

const WAITS_MS = [0, 2_000, 5_000];
const ASK_TIMEOUT_MS = 20_000;

/** 届いていたかを、サーバーに確かめる。届いていれば前の返事、届いていなければ null、確かめられなければ "unknown" */
export async function askSent(t: Try, waits = WAITS_MS): Promise<Already | null | "unknown"> {
  for (const ms of waits) {
    if (ms) await new Promise((r) => setTimeout(r, ms));
    try {
      const res = await fetch("/api/sent", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sendId: sendIdOf(t) }), signal: AbortSignal.timeout(ASK_TIMEOUT_MS) });
      if (!res.ok) continue;
      const { sent, upMs } = (await res.json()) as { sent: Already | null; upMs: number };
      if (sent) return sent;
      return upMs < Date.now() - t.at ? "unknown" : null;
    } catch {
      // まだつながらない。少し待って、もう一度聞く
    }
  }
  return "unknown";
}

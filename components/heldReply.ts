import type { Pick } from "@/lib/reportDecisions";

/**
 * 報告の「決める事」で押した返事の控え(#1625)。押してから送るまでの4秒と、送り終わるまでの間、端末に残す。
 *
 * 待っている間に画面を離れると、消えていくページから送る。ブラウザは、この要求を時々捨てる
 * (読み直しと URL での移動で、32回のうち7回消えた。keepalive・sendBeacon のどちらでも同じ)。押したのに届かず、人間には分からない。
 * そこで、次に開いたページが控えを見て、届いていない物を送り直す(components/HeldReplies.tsx)。
 * サーバーは、見ていた報告の時刻(reportedAt)が今の報告と違う返事を断る。先に届いていれば2通目は断られ、二重にならない。
 */
export interface KeptReply {
  taskId: string;
  seq: number | null;
  /** 知らせに出す、選んだ物の中身(「直してから出す」。#1788) */
  label: string;
  body: { action: "reject"; picks: Pick[]; note: string; reportedAt: string | null };
  /** 押した時刻(ミリ秒) */
  at: number;
  /** 押したタブ。同じタブの次のページなら、前のページはもう無いので、待たずに送れる */
  tab: string;
}

/** 押してから送るまでの間(ミリ秒)。この間は「取り消す」で戻せる */
export const HOLD_MS = 4_000;
/** 別のタブで押した物を待つ余裕。そのタブが自分で送り終えるのを待つ */
const OTHER_TAB_MS = 3_000;
const KEY = "todo:held-replies";
const TAB_KEY = "todo:tab";

/** このページが自分で送る返事(タスクの id)。送り直しの対象から外す */
const mine = new Set<string>();

/** タブの印。読み直しても同じ。使えない端末では空(別のタブと同じ扱いになり、少し待ってから送る) */
export function tabId(): string {
  try {
    const had = sessionStorage.getItem(TAB_KEY);
    if (had) return had;
    const made = `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    sessionStorage.setItem(TAB_KEY, made);
    return made;
  } catch {
    return "";
  }
}

export function readKept(): KeptReply[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? "[]") as KeptReply[];
    return Array.isArray(list) ? list.filter((k) => k && typeof k.taskId === "string" && typeof k.at === "number" && k.body?.action === "reject") : [];
  } catch {
    return [];
  }
}

function writeKept(list: KeptReply[]) {
  try {
    if (list.length) localStorage.setItem(KEY, JSON.stringify(list));
    else localStorage.removeItem(KEY);
  } catch {
    // 端末に残せない時は、離れる時の送信だけに頼る(前と同じ)
  }
}

/** 押した返事を控える。同じタスクの前の控えは、新しい返事に置き換える */
export function keepReply(k: KeptReply) {
  mine.add(k.taskId);
  writeKept([...readKept().filter((x) => x.taskId !== k.taskId), k]);
}

/** 控えを捨てる(取り消した・届いた)。後から押した別の返事の控えは消さない */
export function dropReply(taskId: string, at: number) {
  writeKept(readKept().filter((x) => x.taskId !== taskId || x.at !== at));
}

/** このページの分は終わり。控えが残っていれば、送り直しに任せる */
export function releaseReply(taskId: string) {
  mine.delete(taskId);
}

/** 送り直してよくなるまでの時間(ミリ秒)。0なら今すぐ。このページが自分で送る物は null */
export function resendIn(k: KeptReply, now: number, tab: string): number | null {
  if (mine.has(k.taskId)) return null;
  if (tab && k.tab === tab) return 0;
  return Math.max(0, k.at + HOLD_MS + OTHER_TAB_MS - now);
}

/** 送り直した答えで、控えを捨ててよいか。届いた・断られた(もう届いている、か報告が新しい)なら捨てる。ログイン切れとサーバーの失敗は残す */
export function settled(status: number): boolean {
  return status < 400 || (status < 500 && status !== 401 && status !== 408 && status !== 429);
}

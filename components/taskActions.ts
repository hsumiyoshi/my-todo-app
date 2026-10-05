"use client";

import { REFRESH_EVENT } from "./QuickAdd";
import { STATUS_LABELS, type ApiTask } from "./types";

/**
 * 一覧からのタスク更新を一か所にまとめる。
 * - 失敗を握りつぶさずトーストで伝える
 * - 電波が無い時は localStorage に積み、つながったら順に送り直す(通勤中の操作を消さない)
 * - 一覧の取得結果も保存し、オフラインでも最後に見た一覧を出せるようにする
 */

export const TOAST_EVENT = "todo:toast";
/** 出ているトーストを消す(モーダルを開いた時など) */
export const TOAST_CLEAR_EVENT = "todo:toast-clear";
/** どの画面からでもタスクをモーダルで開く(detail: { id })。PWAで別ページに飛んで戻れなくなるのを防ぐ */
export const OPEN_TASK_EVENT = "todo:open-task";

export function openTask(id: string) {
  window.dispatchEvent(new CustomEvent(OPEN_TASK_EVENT, { detail: { id } }));
}

// 1タップ完了の直後は、次の行が同じ位置に繰り上がる。二度打ちで次の行まで完了しないよう少し待つ
let lastQuickDoneAt = 0;
export function quickDoneBlocked(): boolean {
  return Date.now() - lastQuickDoneAt < 450;
}
export const QUEUE_EVENT = "todo:queue";

/** 取り消し付きトーストを出しておく時間(ToastHost と共有) */
export const UNDO_TOAST_MS = 6000;

const QUEUE_KEY = "todo:queue";
const CACHE_PREFIX = "todo:cache:";

export interface ToastSpec {
  /** 同じ id のトーストは置き換える(連続完了を1枚にまとめる等) */
  id?: string;
  text: string;
  tone?: "info" | "error";
  action?: { label: string; run: () => void };
}

export function showToast(toast: ToastSpec) {
  window.dispatchEvent(new CustomEvent(TOAST_EVENT, { detail: toast }));
}

interface QueuedPatch {
  id: string;
  patch: Record<string, unknown>;
  at: string;
}

export function readQueue(): QueuedPatch[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    return raw ? (JSON.parse(raw) as QueuedPatch[]) : [];
  } catch {
    return [];
  }
}

function writeQueue(queue: QueuedPatch[]) {
  try {
    if (queue.length) localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
    else localStorage.removeItem(QUEUE_KEY);
  } catch {
    // 保存できない環境では再送できないが、操作自体は止めない
  }
  window.dispatchEvent(new CustomEvent(QUEUE_EVENT));
}

function refresh() {
  window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
}

export type PatchResult =
  | { ok: true; task: ApiTask }
  | { ok: false; queued: boolean; error?: string };

async function sendPatch(id: string, patch: Record<string, unknown>): Promise<Response> {
  return fetch(`/api/tasks/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
}

export async function patchTask(id: string, patch: Record<string, unknown>): Promise<PatchResult> {
  let res: Response;
  try {
    res = await sendPatch(id, patch);
  } catch {
    writeQueue([...readQueue(), { id, patch, at: new Date().toISOString() }]);
    // 完了は completeWithUndo が「送信待ち」付きのトーストを出すので、ここでは重ねない
    if (patch.status !== "done") {
      showToast({ id: "queued", text: "オフラインのため送信待ちにしました。つながったら自動で送ります" });
    }
    return { ok: false, queued: true };
  }
  if (res.ok) {
    const data = await res.json().catch(() => null);
    refresh();
    return { ok: true, task: data?.task };
  }
  const error = (await res.json().catch(() => null))?.error ?? `HTTP ${res.status}`;
  showToast({ text: `更新できませんでした: ${error}`, tone: "error" });
  refresh();
  return { ok: false, queued: false, error };
}

let flushing = false;

/** 送信待ちを古い順に送り直す。通信できなければ次の機会に回す */
export async function flushQueue(): Promise<void> {
  if (flushing) return;
  const queue = readQueue();
  if (queue.length === 0) return;
  flushing = true;
  let sent = 0;
  try {
    while (queue.length > 0) {
      const item = queue[0];
      let res: Response;
      try {
        res = await sendPatch(item.id, item.patch);
      } catch {
        break;
      }
      if (res.status >= 500) break;
      if (!res.ok) {
        // 4xx は再送しても通らない(削除済み・検証エラー等)。捨てて知らせる
        const error = (await res.json().catch(() => null))?.error ?? `HTTP ${res.status}`;
        showToast({ text: `送信待ちの更新を1件破棄しました: ${error}`, tone: "error" });
      }
      queue.shift();
      writeQueue(queue);
      sent++;
    }
  } finally {
    flushing = false;
  }
  if (sent > 0) {
    if (queue.length === 0) showToast({ text: `送信待ちの更新${sent}件を送りました` });
    refresh();
  }
}

/** 送信待ちの更新を表示用に重ねる(オフラインで完了した行が残り続けないように) */
export function applyQueued(tasks: ApiTask[]): ApiTask[] {
  const queue = readQueue();
  if (queue.length === 0) return tasks;
  return tasks.map((t) => {
    let next = t;
    for (const q of queue) {
      if (q.id !== t.id || q.patch.revert) continue;
      next = { ...next, ...(q.patch as Partial<ApiTask>) };
    }
    return next;
  });
}

/**
 * 一覧取得。成功したら保存し、通信できなければ保存済みの結果を返す。
 * 401 はそのまま返す(ログイン切れを隠さない)
 */
export async function fetchTasksCached(
  url: string
): Promise<{ status: number; tasks: ApiTask[] | null; offline: boolean }> {
  try {
    const res = await fetch(url);
    if (!res.ok) return { status: res.status, tasks: null, offline: false };
    const data = await res.json();
    try {
      localStorage.setItem(CACHE_PREFIX + url, JSON.stringify(data.tasks));
    } catch {
      // 容量超過などは無視(キャッシュはおまけ)
    }
    return { status: res.status, tasks: data.tasks, offline: false };
  } catch {
    try {
      const raw = localStorage.getItem(CACHE_PREFIX + url);
      return { status: 0, tasks: raw ? (JSON.parse(raw) as ApiTask[]) : null, offline: true };
    } catch {
      return { status: 0, tasks: null, offline: true };
    }
  }
}

/** 送信待ちから、まだ送っていない更新を取り除く(オフライン中の完了の取り消し) */
function dequeue(id: string, patch: Record<string, unknown>): boolean {
  const queue = readQueue();
  const key = JSON.stringify(patch);
  const idx = queue.findIndex((q) => q.id === id && JSON.stringify(q.patch) === key);
  if (idx < 0) return false;
  queue.splice(idx, 1);
  writeQueue(queue);
  return true;
}

// 直近6秒に完了したタスク。続けて完了したら1枚のトーストにまとめ、取り消しは全件に効かせる
let recentDone: { task: ApiTask; queued: boolean }[] = [];
let recentTimer: ReturnType<typeof setTimeout> | null = null;

/** 完了にして「取り消す」付きのトーストを出す(モバイルの1タップ完了用) */
export async function completeWithUndo(task: ApiTask) {
  lastQuickDoneAt = Date.now();
  const result = await patchTask(task.id, { status: "done" });
  if (!result.ok && !result.queued) return;
  recentDone = [...recentDone.filter((r) => r.task.id !== task.id), { task, queued: !result.ok }];
  if (recentTimer) clearTimeout(recentTimer);
  recentTimer = setTimeout(() => {
    recentDone = [];
  }, 6000);
  const batch = recentDone;
  // 番号だけでは何を完了したか分からないので、直近のタイトルを出す
  const latest = batch[batch.length - 1].task;
  const name = latest.title.length > 18 ? `${latest.title.slice(0, 18)}…` : latest.title;
  showToast({
    id: "complete",
    text:
      batch.length > 1
        ? `「${name}」ほか${batch.length - 1}件を完了にしました`
        : `「${name}」を完了にしました${batch[0].queued ? "(送信待ち)" : ""}`,
    action: {
      label: batch.length > 1 ? "すべて取り消す" : "取り消す",
      run: () => {
        recentDone = [];
        for (const r of batch) {
          // 送信待ちならキューから外すだけ。送信済みなら直前のステータスへ戻す(サーバー側で履歴から復元)
          if (r.queued && dequeue(r.task.id, { status: "done" })) continue;
          void patchTask(r.task.id, { revert: true });
        }
        window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
      },
    },
  });
}

/** 締切が新しいやる日より前なら、締切もやる日に合わせる(予定だけ動かして締切超過に残り続けないように) */
export const dueFollows = (t: ApiTask, date: string): { dueDate?: string } =>
  t.dueDate && t.dueDate < date ? { dueDate: date } : {};

/**
 * 一覧から予定日(やる日)を動かす。過ぎた締切もやる日に揃え、その旨をコメントに残す。
 * 行が別のグループへ移って視界から消えるので、行き先と「取り消す」をトーストで出す
 */
export async function rescheduleTask(task: ApiTask, date: string, destination?: string) {
  const follows = dueFollows(task, date);
  const result = await patchTask(task.id, { scheduledDate: date, ...follows });
  if (!result.ok && !result.queued) return;
  // 締切を動かした記録(📅)は、取り消しの猶予(トーストが消えるまで)を過ぎてから残す。
  // 先に残すと、取り消した後も「締切を変更」が履歴に残って実際の締切と食い違う
  let cancelNote = () => {};
  if (follows.dueDate && result.ok) {
    const text = `📅 予定を動かしたため締切を ${follows.dueDate.slice(5).replace("-", "/")} に変更`;
    const post = () => {
      clearTimeout(timer);
      window.removeEventListener("pagehide", post);
      void fetch(`/api/tasks/${task.id}/comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, kind: "note" }),
        keepalive: true,
      }).catch(() => {});
    };
    const timer = setTimeout(post, UNDO_TOAST_MS + 500);
    // 猶予中に画面を閉じても記録は残す
    window.addEventListener("pagehide", post);
    cancelNote = () => {
      clearTimeout(timer);
      window.removeEventListener("pagehide", post);
    };
  }
  const name = task.title.length > 14 ? `${task.title.slice(0, 14)}…` : task.title;
  showToast({
    id: "reschedule",
    text: `「${name}」を${destination ? `「${destination}」へ` : `${date.slice(5).replace("-", "/")} に`}移しました${
      follows.dueDate ? "(締切も変更)" : ""
    }`,
    action: {
      label: "取り消す",
      run: () => {
        cancelNote();
        if (!result.ok && dequeue(task.id, { scheduledDate: date, ...follows })) {
          window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
          return;
        }
        void patchTask(task.id, {
          scheduledDate: task.scheduledDate ?? null,
          ...(follows.dueDate ? { dueDate: task.dueDate ?? null } : {}),
        });
      },
    },
  });
}

/**
 * 一覧からステータスを移す(完了以外)。行が別のグループへ移って視界から消えるので、
 * 行き先と「取り消す」をトーストで出す。他者待ちは待ち相手も一緒に入れる
 */
export async function moveStatus(task: ApiTask, status: string, waitingFor?: string) {
  const patch: Record<string, unknown> = { status, ...(waitingFor !== undefined ? { waitingFor } : {}) };
  const result = await patchTask(task.id, patch);
  if (!result.ok && !result.queued) return;
  const name = task.title.length > 14 ? `${task.title.slice(0, 14)}…` : task.title;
  const where = `${STATUS_LABELS[status] ?? status}${waitingFor ? `(${waitingFor})` : ""}`;
  showToast({
    id: "move",
    text: `「${name}」を${where}へ移しました${result.ok ? "" : "(送信待ち)"}`,
    action: {
      label: "取り消す",
      run: () => {
        if (!result.ok && dequeue(task.id, patch)) {
          window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
          return;
        }
        void patchTask(task.id, {
          status: task.status,
          ...(waitingFor !== undefined ? { waitingFor: task.waitingFor ?? "" } : {}),
        });
      },
    },
  });
}


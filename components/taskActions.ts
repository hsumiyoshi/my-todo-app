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
/** id を指定してトーストを1枚消す(detail: { id }) */
export const TOAST_DISMISS_EVENT = "todo:toast-dismiss";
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

/** 一覧を取れなかった時の表示(「読み込み中…」のまま止まらないように) */
export const OFFLINE_LOADING = "オフラインのため未取得です。接続すると更新します";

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
  /** 送信待ちの1件を見分ける番号(中身が同じ2件も区別する) */
  qid: string;
  id: string;
  patch: Record<string, unknown>;
  at: string;
  /** create は新規追加(POST /api/tasks の本文を patch に持つ)。番号は送信後に付く */
  kind?: "create";
  /** 再送中(応答待ち)。この間の取り消しはキューから外さず、送り終えてから戻す */
  sending?: boolean;
  /** 再送中に取り消された。送り終えたら戻しを送る */
  undo?: boolean;
}

const newQid = () => `q${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

function enqueue(item: Omit<QueuedPatch, "qid" | "at">) {
  writeQueue([...readQueue(), { ...item, qid: newQid(), at: new Date().toISOString() }]);
}

/** 圏外で追加した物を送信待ちに積む(通勤中の発注を、電波が戻る前に消さない) */
export function enqueueCreate(body: Record<string, unknown>) {
  enqueue({ id: "new", patch: body, kind: "create" });
}

/** 送れなかった更新を送信待ちに積む(タスク詳細の編集も、一覧の操作と同じ1本の列で古い順に送る) */
export function enqueuePatch(id: string, patch: Record<string, unknown>) {
  enqueue({ id, patch });
}

export function readQueue(): QueuedPatch[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    const list = raw ? (JSON.parse(raw) as QueuedPatch[]) : [];
    // 番号の無い古い形の項目(前の版で積んだ物)にも番号を振り、書き戻す。
    // 書き戻さないと読むたびに番号が変わり、送った後も消せずに同じ更新を送り続ける
    if (list.every((q) => q.qid)) return list;
    const numbered = list.map((q) => (q.qid ? q : { ...q, qid: newQid() }));
    localStorage.setItem(QUEUE_KEY, JSON.stringify(numbered));
    return numbered;
  } catch {
    return [];
  }
}

/** 送信待ちの追加のタイトル(一覧に薄く出す。番号は送信後に付く) */
export function queuedAdds(): string[] {
  return readQueue()
    .filter((q) => q.kind === "create")
    .map((q) => {
      const quick = String(q.patch.quick ?? q.patch.title ?? "");
      // 記法(#タグ・due: など)を外したタイトルだけを見せる
      return quick.replace(/\s(ac:|ac:).*$/, "").replace(/(^|\s)(#\S+|@ai|p[0-3]|due:\S+|sched:\S+|every:\S+)/g, "").trim() || quick;
    });
}

/** 送信待ちの1件を書き換える(番号で探す) */
function updateQueued(qid: string, change: Partial<QueuedPatch> | null) {
  const queue = readQueue();
  const idx = queue.findIndex((q) => q.qid === qid);
  if (idx < 0) return;
  if (change === null) queue.splice(idx, 1);
  else queue[idx] = { ...queue[idx], ...change };
  writeQueue(queue);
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

/**
 * 応答を待つ上限。iOS は圏内表示のまま通らない場面が多く、navigator.onLine では拾えない。
 * 超えたら送信待ちに回す(同じ更新の再送は、状態が同じなら台帳で何も起きない)
 */
const SEND_TIMEOUT_MS = 8000;

async function sendPatch(id: string, patch: Record<string, unknown>): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), SEND_TIMEOUT_MS);
  try {
    return await fetch(`/api/tasks/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

/** 追加の送信。応答を待つ上限は更新と同じ(無限に待つと再送が止まったままになる) */
async function sendCreate(body: Record<string, unknown>): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), SEND_TIMEOUT_MS);
  try {
    return await fetch("/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 送信中の更新。応答を待たずに一覧へ重ね、押した行をその場で動かす(電波が弱いと押しても何も起きず、二度押しになる)。
 * 成功後もしばらく残し、一覧の再取得が終わる前に行が一瞬戻るのを防ぐ
 */
const inflight = new Map<string, { id: string; patch: Record<string, unknown> }>();
let inflightSeq = 0;
function addInflight(id: string, patch: Record<string, unknown>): string {
  const key = `f${++inflightSeq}`;
  inflight.set(key, { id, patch });
  window.dispatchEvent(new CustomEvent(QUEUE_EVENT));
  return key;
}
function dropInflight(key: string, delayMs = 0) {
  const drop = () => {
    if (inflight.delete(key)) window.dispatchEvent(new CustomEvent(QUEUE_EVENT));
  };
  if (delayMs) setTimeout(drop, delayMs);
  else drop();
}

export async function patchTask(
  id: string,
  patch: Record<string, unknown>,
  opts: { quiet?: boolean } = {}
): Promise<PatchResult> {
  let res: Response;
  // 同じタスクへの新しい更新(取り消しを含む)が来たら、古い送信中の重ねを外す(取り消した行が数秒戻らないのを防ぐ)
  for (const [k, v] of inflight) if (v.id === id) inflight.delete(k);
  const key = patch.revert ? null : addInflight(id, patch);
  try {
    res = await sendPatch(id, patch);
  } catch {
    if (key) dropInflight(key);
    enqueue({ id, patch });
    // 完了・予定変更・移動は呼び出し側が「送信待ち」付きのトーストを出すので、ここでは重ねない
    if (patch.status !== "done" && !opts.quiet) {
      showToast({ id: "queued", text: "オフラインのため送信待ちにしました。つながったら自動で送ります" });
    }
    return { ok: false, queued: true };
  }
  if (res.ok) {
    const data = await res.json().catch(() => null);
    refresh();
    if (key) dropInflight(key, 4000);
    return { ok: true, task: data?.task };
  }
  if (key) dropInflight(key);
  const error = (await res.json().catch(() => null))?.error ?? `HTTP ${res.status}`;
  showToast({ text: `更新できませんでした: ${error}`, tone: "error" });
  refresh();
  return { ok: false, queued: false, error };
}

let flushing = false;

/** 送信待ちを古い順に送り直す。通信できなければ次の機会に回す */
export async function flushQueue(): Promise<void> {
  if (flushing) return;
  if (readQueue().length === 0) return;
  flushing = true;
  let sent = 0;
  try {
    for (;;) {
      // 毎回いまの送信待ちから先頭を取る(再送の間に積まれた物・取り消された物を反映する)
      const item = readQueue().find((q) => !q.sending) ?? readQueue()[0];
      if (!item) break;
      updateQueued(item.qid, { sending: true });
      let res: Response;
      try {
        res = item.kind === "create" ? await sendCreate(item.patch) : await sendPatch(item.id, item.patch);
      } catch {
        updateQueued(item.qid, { sending: false });
        break;
      }
      if (res.status >= 500) {
        updateQueued(item.qid, { sending: false });
        break;
      }
      const latest = readQueue().find((q) => q.qid === item.qid);
      if (!res.ok) {
        // 4xx は再送しても通らない(削除済み・検証エラー等)。捨てて知らせる
        const error = (await res.json().catch(() => null))?.error ?? `HTTP ${res.status}`;
        showToast({ text: `送信待ちの更新を1件破棄しました: ${error}`, tone: "error" });
      } else if (latest?.undo && item.kind !== "create" && typeof item.patch.status === "string") {
        // 再送中に取り消された: 送り終えたので、送った状態からだけ戻す(戻しが2回届いても往復しない)
        enqueue({ id: item.id, patch: { revert: true, from: item.patch.status } });
      }
      updateQueued(item.qid, null);
      sent++;
    }
  } finally {
    flushing = false;
  }
  if (sent > 0) {
    if (readQueue().length === 0) showToast({ text: `送信待ちの更新${sent}件を送りました` });
    refresh();
  }
}

/** 送信待ちの更新を表示用に重ねる(オフラインで完了した行が残り続けないように) */
export function applyQueued(tasks: ApiTask[]): ApiTask[] {
  const queue = [...readQueue(), ...inflight.values()];
  if (queue.length === 0) return tasks;
  return tasks.map((t) => {
    let next = t;
    for (const q of queue) {
      if (q.id !== t.id || q.patch.revert || ("kind" in q && q.kind === "create") || ("undo" in q && q.undo)) continue;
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
/**
 * 送信待ちから、まだ送っていない更新を取り除く(オフライン中の取り消し)。
 * 再送中(応答待ち)の物は外さず「取り消し」の印を付け、送り終えてから戻す。どちらでも true
 */
function dequeue(id: string, patch: Record<string, unknown>): boolean {
  const key = JSON.stringify(patch);
  const item = readQueue().find((q) => q.id === id && JSON.stringify(q.patch) === key);
  if (!item) return false;
  updateQueued(item.qid, item.sending ? { undo: true } : null);
  return true;
}

// 直近6秒に完了したタスク。続けて完了したら1枚のトーストにまとめ、取り消しは全件に効かせる
let recentDone: { task: ApiTask; result: Promise<PatchResult>; queued?: boolean }[] = [];
let recentTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * 完了にして「取り消す」付きのトーストを出す(モバイルの1タップ完了用)。
 * 応答を待たずにトーストを出す。行は送信中の更新として先に消える(電波が弱くても押した手応えを返す)
 */
export async function completeWithUndo(task: ApiTask) {
  lastQuickDoneAt = Date.now();
  const result = patchTask(task.id, { status: "done" });
  const entry: { task: ApiTask; result: Promise<PatchResult>; queued?: boolean } = { task, result };
  recentDone = [...recentDone.filter((r) => r.task.id !== task.id), entry];
  if (recentTimer) clearTimeout(recentTimer);
  recentTimer = setTimeout(() => {
    recentDone = [];
  }, 6000);
  const batch = recentDone;
  const toast = () => {
    // 番号だけでは何を完了したか分からないので、直近のタイトルを出す
    const latest = batch[batch.length - 1].task;
    const name = latest.title.length > 18 ? `${latest.title.slice(0, 18)}…` : latest.title;
    const queued = batch.some((r) => r.queued);
    showToast({
      id: "complete",
      text:
        (batch.length > 1 ? `「${name}」ほか${batch.length - 1}件を完了にしました` : `「${name}」を完了にしました`) +
        (queued ? "(送信待ち)" : ""),
      action: {
        label: batch.length > 1 ? "すべて取り消す" : "取り消す",
        run: () => {
          recentDone = [];
          for (const r of batch) {
            // 完了の送信が終わってから戻す(戻しが先に届くと、後から着いた完了で完了のままになる)。
            // 送信待ちならキューから外すだけ。送信済みなら直前のステータスへ戻す(サーバー側で履歴から復元)
            void r.result.then((res) => {
              if (!res.ok && !res.queued) return;
              if (!res.ok && dequeue(r.task.id, { status: "done" })) {
                window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
                return;
              }
              void patchTask(r.task.id, { revert: true, from: "done" });
            });
          }
          window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
        },
      },
    });
  };
  // 応答を待たずに出す(電波が弱くても、押した手応えをすぐ返す)
  toast();
  const res = await result;
  if (!res.ok && res.queued) {
    // 送信待ちに回ったら、同じトーストを「送信待ち」付きに差し替える。
    // 8秒の打ち切りで回った時は最初のトーストが消えているので、この1件の取り消し付きで出し直す
    entry.queued = true;
    if (recentDone.includes(entry)) toast();
    else {
      const name = task.title.length > 18 ? `${task.title.slice(0, 18)}…` : task.title;
      showToast({
        id: "complete",
        text: `「${name}」の完了は送信待ちです。つながったら送ります`,
        action: {
          label: "取り消す",
          run: () => {
            if (dequeue(task.id, { status: "done" })) window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
            else void patchTask(task.id, { revert: true, from: "done" });
          },
        },
      });
    }
  } else if (!res.ok) {
    // 送れなかった(検証エラー等)時は、完了のトーストを消す(失敗のトーストが上に出る)
    recentDone = recentDone.filter((r) => r !== entry);
    window.dispatchEvent(new CustomEvent(TOAST_DISMISS_EVENT, { detail: { id: "complete" } }));
  }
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
  const md = (d: string) => d.slice(5).replace("-", "/");
  // 締切を動かした理由(📅)は、更新と同じ要求で台帳に残す。取り消した時は取り消しも記録する。
  // 以前は取り消しの猶予が過ぎてから画面のタイマーで送っていたが、iOS が PWA を裏で止めると欠けた
  const patch: Record<string, unknown> = {
    scheduledDate: date,
    ...follows,
    ...(follows.dueDate ? { note: `📅 予定を動かしたため締切を ${md(follows.dueDate)} に変更` } : {}),
  };
  const result = await patchTask(task.id, patch, { quiet: true });
  if (!result.ok && !result.queued) return;
  const name = task.title.length > 14 ? `${task.title.slice(0, 14)}…` : task.title;
  showToast({
    id: "reschedule",
    text: `「${name}」を${destination ? `「${destination}」へ` : `${md(date)} に`}移しました${
      follows.dueDate ? "(締切も変更)" : ""
    }${result.ok ? "" : "(送信待ち)"}`,
    action: {
      label: "取り消す",
      run: () => {
        if (!result.ok && dequeue(task.id, patch)) {
          window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
          return;
        }
        void patchTask(task.id, {
          scheduledDate: task.scheduledDate ?? null,
          ...(follows.dueDate
            ? {
                dueDate: task.dueDate ?? null,
                note: `📅 締切の変更を取り消した(${task.dueDate ? md(task.dueDate) : "締切なし"} に戻した)`,
              }
            : {}),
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
  const result = await patchTask(task.id, patch, { quiet: true });
  if (!result.ok && !result.queued) return;
  const name = task.title.length > 14 ? `${task.title.slice(0, 14)}…` : task.title;
  const where = `${STATUS_LABELS[status] ?? status}${waitingFor ? `(${waitingFor})` : ""}`;
  // 判断待ちから動かすと、未回答の質問は取り下げられて戻らない(判断待ちには質問からしか入れない)。
  // 押しても失敗する「取り消す」は出さず、戻せないことを伝える
  if (task.status === "waiting") {
    showToast({
      id: "move",
      text: `「${name}」を${where}へ移しました。未回答の質問は取り下げました(戻せません)${result.ok ? "" : "(送信待ち)"}`,
    });
    return;
  }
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
        // 他者待ちから動かすと待ち相手は消える(台帳の規則)。戻す時は相手ごと戻す
        void patchTask(task.id, {
          status: task.status,
          ...(waitingFor !== undefined || task.status === "waiting_ext" ? { waitingFor: task.waitingFor ?? "" } : {}),
        });
      },
    },
  });
}


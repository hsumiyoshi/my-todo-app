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
  /** 結果で置き換わるまで消さない(「取り消しています…」など進行中の知らせ) */
  sticky?: boolean;
}

// 別のタブが送信待ちを書き換えたら、このタブの表示も重ね直す
if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key === "todo:queue") window.dispatchEvent(new CustomEvent("todo:queue"));
  });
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
  /** 取り消す時に送る逆の更新(完了は revert、移動・予定変更は元の値)。届いたかもしれない物を戻すのに使う */
  undoPatch?: Record<string, unknown>;
  /** 8秒の打ち切りで積んだ物。台帳には届いているかもしれない(取り消しは外すだけでなく逆の更新も送る) */
  maybeSent?: boolean;
  /** 破棄した時に何が消えたかを伝える名前(「#12 の完了」など) */
  label?: string;
}

/** 打ち切り(AbortError)か。打ち切りは届いたかもしれず、圏外の失敗(TypeError)は届いていない */
const isTimeout = (err: unknown) => err instanceof DOMException && err.name === "AbortError";

const newQid = () => `q${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

function enqueue(item: Omit<QueuedPatch, "qid" | "at">) {
  writeQueue([...readQueue(), { ...item, qid: newQid(), at: new Date().toISOString() }]);
}

/** 圏外で追加した物を送信待ちに積む(通勤中の発注を、電波が戻る前に消さない) */
export function enqueueCreate(body: Record<string, unknown>) {
  enqueue({ id: "new", patch: body, kind: "create", label: `追加「${String(body.quick ?? body.title ?? "").slice(0, 20)}」` });
}

/**
 * 送れなかった更新を送信待ちに積む(タスク詳細の編集も、一覧の操作と同じ1本の列で古い順に送る)。
 * 詳細の編集は、まだ送っていない同じタスクの編集に重ねる(列に古い版を残すと、再送で新しい版を上書きした)
 */
export function enqueuePatch(id: string, patch: Record<string, unknown>, label?: string) {
  const queue = readQueue();
  const last = queue[queue.length - 1];
  if (last && last.id === id && !last.sending && !last.kind && last.label === label && label?.endsWith("の編集")) {
    last.patch = { ...last.patch, ...patch };
    writeQueue(queue);
    return;
  }
  enqueue({ id, patch, label });
}

/** このタスクに送信待ちの更新があるか(詳細の保存も、残っていれば列の後ろに積む) */
export function hasQueued(id: string): boolean {
  return readQueue().some((q) => q.id === id);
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
      // 記法(#タグ・due: など)と受け入れ条件(改行・全角コロンを含む)を外したタイトルだけを見せる
      return quick.replace(/\sac[::][\s\S]*$/, "").replace(/(^|\s)(#\S+|@ai|p[0-3]|due:\S+|sched:\S+|every:\S+)/g, "").trim() || quick;
    });
}

/** 送信待ちの1件を、同じ位置の別の項目に差し替える(逆の更新など) */
function replaceQueued(qid: string, item: Omit<QueuedPatch, "qid" | "at">) {
  const queue = readQueue();
  const idx = queue.findIndex((q) => q.qid === qid);
  if (idx < 0) return enqueue(item);
  queue[idx] = { ...item, qid: newQid(), at: queue[idx].at };
  writeQueue(queue);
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
  // behind: 同じタスクの送信待ちの後ろに積んだだけ(回線は生きている。すぐ送る)
  | { ok: false; queued: boolean; error?: string; behind?: boolean };

/**
 * 応答を待つ上限。iOS は圏内表示のまま通らない場面が多く、navigator.onLine では拾えない。
 * 超えたら送信待ちに回す(同じ更新の再送は、状態が同じなら台帳で何も起きない)
 */
const SEND_TIMEOUT_MS = 8000;

/**
 * 応答を8秒で打ち切る fetch。週次・質問カードのように送信待ちへ積まない操作でも、
 * 電波が止まった時にボタンが押せないまま固まらないようにする(打ち切りは例外で返る)
 */
export async function fetchWithTimeout(url: string, init: RequestInit = {}): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), SEND_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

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

/**
 * タスクごとの操作の順番。打ち切りで送信待ちに回す時、その後に始めた操作が触った欄は落とす
 * (後で成功した完了を、打ち切った古い移動の再送が上書きしていた)
 */
let opSeq = 0;
const opLog = new Map<string, { seq: number; keys: string[] }[]>();
function startOp(id: string, patch: Record<string, unknown>): number {
  const seq = ++opSeq;
  const keys = patch.revert ? ["status"] : Object.keys(patch);
  opLog.set(id, [...(opLog.get(id) ?? []).slice(-20), { seq, keys }]);
  return seq;
}
/** seq より後に始めた操作が触った欄 */
function laterKeys(id: string, seq: number): Set<string> {
  return new Set((opLog.get(id) ?? []).filter((o) => o.seq > seq).flatMap((o) => o.keys));
}

export async function patchTask(
  id: string,
  patch: Record<string, unknown>,
  opts: { quiet?: boolean; undoPatch?: Record<string, unknown>; label?: string } = {}
): Promise<PatchResult> {
  let res: Response;
  // 同じタスクへの新しい更新(取り消しを含む)が来たら、古い送信中の重ねを外す(取り消した行が数秒戻らないのを防ぐ)
  for (const [k, v] of inflight) if (v.id === id) inflight.delete(k);
  // 同じタスクの送信待ちが残っていれば、直接送らず列の後ろに積む。
  // 直接送ると、後から再送された古い値が新しい値を上書きした(移動の送信待ち → ○で完了 → 再送で作業中に戻る)
  if (readQueue().some((q) => q.id === id)) {
    enqueue({ id, patch, undoPatch: opts.undoPatch, label: opts.label });
    void flushQueue();
    return { ok: false, queued: true, behind: typeof navigator === "undefined" || navigator.onLine };
  }
  const key = patch.revert ? null : addInflight(id, patch);
  const seq = startOp(id, patch);
  try {
    res = await sendPatch(id, patch);
  } catch (err) {
    if (key) dropInflight(key);
    // 送っている間に同じタスクへ別の操作をしていたら、その操作が触った欄は積まない(後に押した操作を勝たせる)
    const later = laterKeys(id, seq);
    const rest = Object.fromEntries(Object.entries(patch).filter(([k]) => !later.has(k) && !(later.has("status") && k === "revert")));
    const restKeys = Object.keys(rest).filter((k) => k !== "note" && k !== "noteKey");
    if (restKeys.length === 0) return { ok: false, queued: false, error: "superseded" };
    const undoRest = opts.undoPatch
      ? Object.fromEntries(Object.entries(opts.undoPatch).filter(([k]) => !later.has(k)))
      : undefined;
    enqueue({ id, patch: rest, undoPatch: undoRest, label: opts.label, ...(isTimeout(err) ? { maybeSent: true } : {}) });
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

/** 取り消された項目の戻し。逆の更新があればそれを、古い形の完了なら revert を返す */
function inverseOf(item: QueuedPatch): Record<string, unknown> | null {
  if (item.undoPatch) return item.undoPatch;
  const s = item.patch.status;
  return s === "done" || s === "archived" ? { revert: true, from: s } : null;
}

/** 送信待ちを古い順に送り直す。通信できなければ次の機会に回す。複数タブでは1タブだけが送る */
export async function flushQueue(): Promise<void> {
  if (flushing) return;
  if (readQueue().length === 0) return;
  const locks = typeof navigator !== "undefined" ? (navigator as Navigator & { locks?: LockManager }).locks : undefined;
  if (locks) {
    await locks.request("todo-flush", { ifAvailable: true }, async (lock) => {
      if (lock) await flushLocked();
    });
  } else {
    await flushLocked();
  }
}

async function flushLocked(): Promise<void> {
  if (flushing) return;
  flushing = true;
  let sent = 0;
  // 長く待たせた物を送れた時だけ「n件を送りました」と出す(積んですぐ送れた物まで知らせると、圏外かと迷う)
  let staleSent = 0;
  try {
    // このタブはまだ送っていないので、残っている「送信中」は前に落ちた時の名残り。
    // 印を消して先頭から順に送る(後回しにすると古い更新が新しい更新を上書きした)。
    // 送信中に取り消された物は届いたかもしれないので、逆の更新に置き換える
    // 届いたかもしれない物(送信中のまま落ちた・打ち切り)だけ逆の更新にする。届いていない物は外すだけ
    // (届いていない予定変更の逆の更新は、中身の無い更新と「取り消した」の記録を残した)
    writeQueue(
      readQueue().flatMap((q) => {
        if (!q.undo) return [{ ...q, sending: false }];
        if (!q.sending && !q.maybeSent) return [];
        const inverse = inverseOf(q);
        return inverse ? [{ qid: q.qid, id: q.id, patch: inverse, at: q.at }] : [];
      })
    );
    for (;;) {
      // 毎回いまの送信待ちから先頭を取る(再送の間に積まれた物・取り消された物を反映する)
      const item = readQueue()[0];
      if (!item) break;
      updateQueued(item.qid, { sending: true });
      let res: Response;
      try {
        res = item.kind === "create" ? await sendCreate(item.patch) : await sendPatch(item.id, item.patch);
      } catch (err) {
        const timedOut = isTimeout(err);
        const undone = readQueue().find((q) => q.qid === item.qid)?.undo;
        if (undone && !timedOut && !item.maybeSent) {
          // 送れずに取り消された: 届いていないので外すだけ
          updateQueued(item.qid, null);
        } else {
          updateQueued(item.qid, { sending: false, ...(timedOut ? { maybeSent: true } : {}) });
        }
        break;
      }
      if (res.status >= 500) {
        updateQueued(item.qid, { sending: false });
        break;
      }
      if (res.status === 401 || res.status === 403) {
        // ログイン切れは捨てずに止める(ログインし直せば送れる)
        updateQueued(item.qid, { sending: false });
        showToast({ id: "queue-auth", text: "ログインが切れているため送信待ちを送れません。ログインし直してください", tone: "error" });
        break;
      }
      const latest = readQueue().find((q) => q.qid === item.qid);
      if (!res.ok) {
        // 4xx は再送しても通らない(削除済み・検証エラー等)。何が消えたかを添えて知らせる
        const error = (await res.json().catch(() => null))?.error ?? `HTTP ${res.status}`;
        showToast({ text: `送信待ちの${item.label ?? "更新"}を送れず破棄しました: ${error}`, tone: "error" });
        if (item.kind === "create") restoreDraft(String(item.patch.quick ?? ""));
      } else if (latest?.undo && item.kind !== "create") {
        // 再送中に取り消された: 送り終えたので、逆の更新を送る(完了は revert。状態が違えば台帳は何もしない)。
        // 列の末尾でなくこの項目の位置に置く(末尾に置くと、後に積んだ完了を打ち消した)
        const inverse = inverseOf(item);
        if (inverse) {
          replaceQueued(item.qid, { id: item.id, patch: inverse, label: item.label ? `${item.label}の取り消し` : undefined });
          sent++;
          continue;
        }
      }
      updateQueued(item.qid, null);
      sent++;
      if (Date.now() - Date.parse(item.at) > 3000) staleSent++;
    }
  } finally {
    flushing = false;
  }
  if (sent > 0) {
    if (readQueue().length === 0 && staleSent > 0) showToast({ text: `送信待ちの更新${sent}件を送りました` });
    refresh();
  }
}

/** 送れなかった追加の本文を、追加欄の下書きへ戻す(既に下書きがあれば上書きしない) */
function restoreDraft(quick: string) {
  if (!quick) return;
  try {
    const key = "todo:draft:quickadd";
    if (!localStorage.getItem(key)) localStorage.setItem(key, quick);
  } catch {
    // 戻せなくてもトーストで本文の頭は伝えている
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
  if (item.sending) {
    updateQueued(item.qid, { undo: true });
  } else if (item.maybeSent) {
    // 打ち切りで積んだ物は台帳に届いているかもしれない。同じ位置で逆の更新に差し替える
    // (届いていなければ逆の更新は何も変えない。完了の revert は状態が違えば台帳が無視する)
    const inverse = inverseOf(item);
    if (inverse) {
      replaceQueued(item.qid, { id, patch: inverse, label: item.label ? `${item.label}の取り消し` : undefined });
      void flushQueue();
    } else {
      updateQueued(item.qid, null);
    }
  } else {
    updateQueued(item.qid, null);
  }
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
  const result = patchTask(
    task.id,
    { status: "done" },
    { undoPatch: { revert: true, from: "done" }, label: `#${task.seq} の完了` }
  );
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
          // 完了の応答を待ってから戻すので、遅い回線では時間がかかる。押せたことをすぐ見せる。
          // 結果は別の id で出す(その間に別のタスクを完了した時の「取り消す」を上書きしない)
          const latest = batch[batch.length - 1].task;
          const label = latest.title.length > 18 ? `${latest.title.slice(0, 18)}…` : latest.title;
          showToast({ id: "complete-result", text: `「${label}」の完了を取り消しています…`, sticky: true });
          const undone = batch.map((r) =>
            // 完了の送信が終わってから戻す(戻しが先に届くと、後から着いた完了で完了のままになる)。
            // 送信待ちならキューから外す(届いたかもしれない物は逆の更新も積む)。送信済みなら直前の状態へ戻す
            r.result.then(async (res): Promise<boolean> => {
              if (!res.ok && !res.queued) return false;
              if (!res.ok && dequeue(r.task.id, { status: "done" })) return true;
              const back = await patchTask(r.task.id, { revert: true, from: "done" }, { quiet: true });
              return back.ok || (!back.ok && back.queued);
            })
          );
          void Promise.all(undone).then((oks) => {
            window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
            showToast(
              oks.every(Boolean)
                ? {
                    id: "complete-result",
                    text: batch.length > 1 ? `「${label}」ほか${batch.length - 1}件の完了を取り消しました` : `「${label}」の完了を取り消しました`,
                  }
                : {
                    id: "complete-result",
                    text: batch.length > 1 ? `「${label}」ほかの完了を取り消せなかった物があります` : `「${label}」の完了を取り消せませんでした`,
                    tone: "error",
                  }
            );
          });
          window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
        },
      },
    });
  };
  // 応答を待たずに出す(電波が弱くても、押した手応えをすぐ返す)
  toast();
  const res = await result;
  if (!res.ok && res.queued && !res.behind) {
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
  // 定型記録には操作ごとの鍵を付ける。打ち切りの後に再送しても、台帳は同じ鍵の記録を重ねない
  const noteKey = `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const patch: Record<string, unknown> = {
    scheduledDate: date,
    ...follows,
    ...(follows.dueDate ? { note: `📅 予定を動かしたため締切を ${md(follows.dueDate)} に変更`, noteKey } : {}),
  };
  const back: Record<string, unknown> = {
    scheduledDate: task.scheduledDate ?? null,
    ...(follows.dueDate
      ? {
          dueDate: task.dueDate ?? null,
          note: `📅 締切の変更を取り消した(${task.dueDate ? md(task.dueDate) : "締切なし"} に戻した)`,
          noteKey: `${noteKey}u`,
        }
      : {}),
  };
  const result = await patchTask(task.id, patch, { quiet: true, undoPatch: back, label: `#${task.seq} の予定変更` });
  if (!result.ok && !result.queued) return;
  const name = task.title.length > 14 ? `${task.title.slice(0, 14)}…` : task.title;
  showToast({
    id: "reschedule",
    text: `「${name}」を${destination ? `「${destination}」へ` : `${md(date)} に`}移しました${
      follows.dueDate ? "(締切も変更)" : ""
    }${result.ok || result.behind ? "" : "(送信待ち)"}`,
    action: {
      label: "取り消す",
      run: () => {
        if (!result.ok && dequeue(task.id, patch)) {
          window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
          return;
        }
        void patchTask(task.id, back);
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
  // 他者待ちから動かすと待ち相手は消える(台帳の規則)。戻す時は相手ごと戻す
  const back: Record<string, unknown> = {
    status: task.status,
    ...(waitingFor !== undefined || task.status === "waiting_ext" ? { waitingFor: task.waitingFor ?? "" } : {}),
  };
  const result = await patchTask(task.id, patch, {
    quiet: true,
    // 判断待ちからの移動は戻せない(質問は取り下げ済み)ので、逆の更新を持たせない
    ...(task.status === "waiting" ? {} : { undoPatch: back }),
    label: `#${task.seq} の移動`,
  });
  if (!result.ok && !result.queued) return;
  const name = task.title.length > 14 ? `${task.title.slice(0, 14)}…` : task.title;
  const where = `${STATUS_LABELS[status] ?? status}${waitingFor ? `(${waitingFor})` : ""}`;
  // 判断待ちから動かすと、未回答の質問は取り下げられて戻らない(判断待ちには質問からしか入れない)。
  // 押しても失敗する「取り消す」は出さず、戻せないことを伝える
  if (task.status === "waiting") {
    showToast({
      id: "move",
      text: `「${name}」を${where}へ移しました。未回答の質問は取り下げました(戻せません)${result.ok || result.behind ? "" : "(送信待ち)"}`,
    });
    return;
  }
  showToast({
    id: "move",
    text: `「${name}」を${where}へ移しました${result.ok || result.behind ? "" : "(送信待ち)"}`,
    action: {
      label: "取り消す",
      run: () => {
        if (!result.ok && dequeue(task.id, patch)) {
          window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
          return;
        }
        void patchTask(task.id, back);
      },
    },
  });
}


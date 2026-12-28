"use client";

import { parseQuickInput } from "@/lib/quickparse";
import { isWaitingOn } from "@/lib/place";
import { REFRESH_EVENT } from "./QuickAdd";
import { STATUS_LABELS, type ApiTask } from "./types";
import { holdNextRow } from "./holdRow";
import type { ProjectedRecurrence } from "./projected";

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

/**
 * 画面の上に重なった層(モーダル・ベル・パレット・ステータスの小窓・追加シート)の積み重ね。
 * キーと Escape は一番上の層だけが受け、裏の画面のキー操作は層が1枚でもあれば止める
 * (モーダルだけを数えていたので、ベルの数字キーが裏の週次・Inbox整理の判断まで動かした)
 */
let layerStack: number[] = [];
let nextLayerId = 1;
export function pushLayer(): number {
  const id = nextLayerId++;
  layerStack = [...layerStack, id];
  return id;
}
export function popLayer(id: number) {
  layerStack = layerStack.filter((x) => x !== id);
}
export const isTopLayer = (id: number) => layerStack[layerStack.length - 1] === id;
/** 層が1枚でも開いているか(裏の画面のキー操作を止める) */
export const isModalOpen = () => layerStack.length > 0;

/** 開いているタスクのモーダルの数(背景のスクロール止めを外す時期を決める) */
let modalCount = 0;
/** モーダルの数が変わった知らせ。detail.count は今の数(#1564。秘書の窓が、タスクの窓の上に出るかを決める) */
export const MODAL_STATE_EVENT = "todo:modal-state";
const tellModalCount = () => {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(MODAL_STATE_EVENT, { detail: { count: modalCount } }));
};
export const modalLayer = {
  open() {
    modalCount += 1;
    tellModalCount();
  },
  close() {
    modalCount = Math.max(0, modalCount - 1);
    tellModalCount();
  },
  count(): number {
    return modalCount;
  },
};

/**
 * initial: 手元にある値(サブタスクの一覧など)。渡すと読み込みを待たずに描く(白紙の「読み込み中…」が出ていた)。
 * queue: 続けて進めるタスクの並び(#632)。渡すと、詳細に「前へ」「次へ」が出て、閉じずに次のタスクへ移れる。
 * opts.stack: 開いている詳細の上に重ねて開く(#633。文の中の番号から開いた時)。元のタスクへ「戻る」で帰れる。
 * opts.moved: 前へ/次へで移った時(#1758)。スマホで、報告と質問の全文を開いた形で始める
 */
export function openTask(id: string, initial?: ApiTask, queue?: string[], opts?: { stack?: boolean; moved?: boolean }) {
  window.dispatchEvent(new CustomEvent(OPEN_TASK_EVENT, { detail: { id, initial, queue, stack: opts?.stack, moved: opts?.moved } }));
}

/** 頭の地図を、今いる画面の上に開く(components/MapWindow.tsx) */
export const OPEN_MAP_EVENT = "todo:open-map";
export const openMap = () => void window.dispatchEvent(new CustomEvent(OPEN_MAP_EVENT));

/** 計画の日程と、節目を決める窓を、今いる画面の上に開く(components/MilesWindow.tsx。#1776)。key が空なら、最初の計画 */
export const OPEN_MILES_EVENT = "todo:open-miles";
export const openMiles = (key = "") => void window.dispatchEvent(new CustomEvent(OPEN_MILES_EVENT, { detail: { key } }));

/**
 * 並びの中の、前と次のタスク(#632)。開いているタスクが並びに無い時は、「次へ」で並びの先頭へ入る
 * (あなたの番でないカードを開いた後も、番のカードへ進めるように)
 */
export function queueNeighbors(queue: string[], id: string): { prev: string | null; next: string | null; at: number; total: number } {
  const list = queue.filter((x, i) => queue.indexOf(x) === i);
  const at = list.indexOf(id);
  if (at < 0) return { prev: null, next: list[0] ?? null, at: -1, total: list.length };
  return { prev: at > 0 ? list[at - 1] : null, next: list[at + 1] ?? null, at, total: list.length };
}

/** 開いている詳細の状態。trail は、番号から開く前に見ていたタスク(古い順)。「戻る」で1つずつ帰る(#633) */
export interface ModalState {
  id: string | null;
  queue: string[];
  trail: string[];
  /** 前へ/次へで移って来た(#1758) */
  moved?: boolean;
}
/** 戻れる深さの上限(番号を行き来し続けても、覚えを増やし続けない) */
export const MODAL_TRAIL_MAX = 20;

/**
 * 詳細を開く時の、次の状態。
 * - 重ねて開く(stack)時は、今のタスクを trail に積み、並び(queue)は保つ。同じタスクなら何も変えない
 * - ふつうに開く時は、trail を空にし、並びは渡された物に替える(渡されなければ外す)
 * - 前へ/次へで移った時だけ、moved の印を付ける。番号から開いた時・戻った時・一覧から開いた時は付けない
 */
export function openModalState(s: ModalState, open: { id: string; queue?: string[]; stack?: boolean; moved?: boolean }): ModalState {
  if (open.stack && s.id) {
    if (open.id === s.id) return s;
    return { id: open.id, queue: s.queue, trail: [...s.trail, s.id].slice(-MODAL_TRAIL_MAX) };
  }
  return { id: open.id, queue: open.queue ?? [], trail: [], ...(open.moved ? { moved: true } : {}) };
}

/** 「戻る」: trail の最後のタスクへ帰る。帰る先が無ければ、そのまま */
export function backModalState(s: ModalState): ModalState {
  if (s.trail.length === 0) return s;
  return { id: s.trail[s.trail.length - 1], queue: s.queue, trail: s.trail.slice(0, -1) };
}

// 1タップ完了の直後は、次の行が同じ位置に繰り上がる。二度打ちで次の行まで完了しないよう少し待つ
let lastQuickDoneAt = 0;
export function quickDoneBlocked(): boolean {
  return Date.now() - lastQuickDoneAt < 450;
}
export const QUEUE_EVENT = "todo:queue";
/** 送信待ちが 4xx で送れず捨てられた(detail: { id, error })。詳細の保存状態を「保存済み」にしないために使う */
export const QUEUE_DROPPED_EVENT = "todo:queue-dropped";

/** 台帳の拒否理由のうち、英語のままの物を日本語にする */
export function jaError(error: string): string {
  if (/^not found$/i.test(error)) return "タスクが既に削除されています";
  if (/^unauthorized$/i.test(error)) return "ログインが切れています";
  // AI向けの言葉(ask_human)を人に見せない
  if (error.includes("判断待ちには質問(ask_human)")) return "判断待ちへは、AIの質問でだけ移れます";
  return error;
}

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
  /** 2つ目のボタン(追加の知らせの「開く」と、見積りの案の「付ける」を並べる。#1539) */
  action2?: { label: string; run: () => void };
  /** 結果で置き換わるまで消さない(「取り消しています…」など進行中の知らせ) */
  sticky?: boolean;
}

function parseQueue(raw: string | null): QueuedPatch[] {
  try {
    const list = raw ? (JSON.parse(raw) as QueuedPatch[]) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/**
 * 送信待ちだった物を送れた時に、その物の「送信待ちです」のトーストを消す。
 * 完了のトーストは束で共有しているので、他の完了が結果待ち・送信待ちの間は消さない
 * (止まっていた更新が送れた瞬間に、別に押した完了の「取り消す」が消えていた)
 */
function dismissSentToast(label?: string, sentQid?: string) {
  if (label?.endsWith("の完了")) {
    if (recentDone.length || unsettledDone.length || queuedDone().length) return;
    window.dispatchEvent(new CustomEvent(TOAST_DISMISS_EVENT, { detail: { id: "complete" } }));
  } else {
    // 「送信待ちにしました」は全件で同じトーストを使う。完了以外の送信待ちが残る間は閉じない
    // (別のタブが1件送っただけで、このタブの送信待ちが残っていても閉じていた)
    if (readQueue().some((q) => q.qid !== sentQid && !q.label?.endsWith("の完了"))) return;
    window.dispatchEvent(new CustomEvent(TOAST_DISMISS_EVENT, { detail: { id: "queued" } }));
  }
}

/** 送れずに捨てた項目の記録(タブの間で伝える。直近20件) */
const DROPPED_KEY = "todo:dropped";
type Dropped = { qid: string; id: string; error: string; label?: string };
function readDropped(raw: string | null): Dropped[] {
  try {
    const list = raw ? (JSON.parse(raw) as Dropped[]) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
function recordDropped(d: Dropped) {
  try {
    localStorage.setItem(DROPPED_KEY, JSON.stringify([...readDropped(localStorage.getItem(DROPPED_KEY)), d].slice(-20)));
  } catch {
    // 保存できなくても、このタブの知らせは出ている
  }
}

// 別のタブが送信待ちを書き換えたら、このタブの表示も重ね直す
if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key === DROPPED_KEY) {
      // 別のタブが捨てた項目: 待っている呼び出し側に送れなかったと返し、詳細の保存状態も直す。
      // 待ちが既に終わっていても(送信待ちと返した後でも)知らせる(詳細が「保存済み」になっていた)
      const before = new Set(readDropped(e.oldValue).map((d) => d.qid));
      for (const d of readDropped(e.newValue)) {
        if (before.has(d.qid)) continue;
        const own = ownQids.has(d.qid);
        const waiting = waiters.has(d.qid);
        if (waiting) settle(d.qid, { ok: false, queued: false, error: d.error });
        // 開いている詳細が受け持った(編集の保存状態に出した)かを、取り消せるイベントで確かめる
        const handledByDetail = !window.dispatchEvent(
          new CustomEvent(QUEUE_DROPPED_EVENT, { detail: { id: d.id, error: d.error, label: d.label, remote: !own }, cancelable: true })
        );
        // このタブで押して、もう結果を待っていない操作は、ここで1回だけ知らせる。
        // 詳細の編集も、詳細を閉じた後なら知らせる(編集が黙って消えていた)
        if (own && !waiting && !handledByDetail) {
          showToast({ text: `送信待ちの${d.label ?? "更新"}を送れず破棄しました: ${jaError(d.error)}`, tone: "error" });
        }
      }
      return;
    }
    if (e.key !== "todo:queue") return;
    window.dispatchEvent(new CustomEvent("todo:queue"));
    // 別のタブが送り終えて列が減ったら一覧も取り直す(送った完了の行が、次の取得まで Todo に戻って見えた)
    const len = (v: string | null) => {
      try {
        return v ? (JSON.parse(v) as unknown[]).length : 0;
      } catch {
        return 0;
      }
    };
    if (len(e.newValue) < len(e.oldValue)) window.dispatchEvent(new CustomEvent("todo:refresh"));
    // 別のタブが自分の項目を送り終えた: 待っている呼び出し側に送れたと返す(届いた完了を「送信待ち」と知らせていた)
    const left = new Set(readQueue().map((q) => q.qid));
    for (const qid of [...waiters.keys()]) if (!left.has(qid)) settle(qid, { ok: true });
    // 送り終えた物の「送信待ちです」のトーストも消す(送ったタブでしか消えていなかった)
    const dropped = new Set(readDropped(localStorage.getItem(DROPPED_KEY)).map((d) => d.qid));
    for (const q of parseQueue(e.oldValue)) {
      if (!left.has(q.qid) && !dropped.has(q.qid)) dismissSentToast(q.label);
    }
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
  /** 一度送れなかった(打ち切り・圏外・サーバーの失敗)。帯に出た物として「送りました」に数える */
  stalled?: boolean;
  /** 送り始めた時刻。列が動いているか(遅いだけか)を見分ける */
  sendingAt?: string;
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
  /** 一覧に重ねる見た目。完了の取り消し(revert)は中身から戻り先が分からないので、積む時に添える */
  view?: Record<string, unknown>;
  /** 取り消して逆の更新に差し替えた時に重ねる見た目 */
  undoView?: Record<string, unknown>;
}

/** 打ち切り(AbortError)か。打ち切りは届いたかもしれず、圏外の失敗(TypeError)は届いていない */
const isTimeout = (err: unknown) => err instanceof DOMException && err.name === "AbortError";

const newQid = () => `q${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/** 積めなければ null(容量超過・保存を禁じた端末) */
/** このタブで積んだ項目。別のタブが捨てた時、自分で押した操作かを見分ける(「別の画面の…」と出ていた) */
const ownQids = new Set<string>();

function enqueue(item: Omit<QueuedPatch, "qid" | "at">): string | null {
  const qid = newQid();
  ownQids.add(qid);
  return writeQueue([...readQueue(), { ...item, qid, at: new Date().toISOString() }]) ? qid : null;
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
      // 記法(#タグ・due:・時刻 など)と受け入れ条件を外したタイトルだけを見せる(読み方は台帳と同じ)
      return parseQuickInput(quick, new Date().toLocaleDateString("sv-SE")).title || quick;
    });
}

/** 送信待ちの1件を、同じ位置の別の項目に差し替える(逆の更新など) */
function replaceQueued(qid: string, item: Omit<QueuedPatch, "qid" | "at">) {
  const queue = readQueue();
  const idx = queue.findIndex((q) => q.qid === qid);
  if (idx < 0) {
    enqueue(item);
    return;
  }
  const replaced = newQid();
  ownQids.add(replaced);
  queue[idx] = { ...item, qid: replaced, at: queue[idx].at };
  writeQueue(queue);
}

/** 送信待ちの1件を書き換える(番号で探す) */
function updateQueued(qid: string, change: Partial<QueuedPatch> | null): boolean {
  const queue = readQueue();
  const idx = queue.findIndex((q) => q.qid === qid);
  if (idx < 0) return false;
  if (change === null) queue.splice(idx, 1);
  else queue[idx] = { ...queue[idx], ...change };
  return writeQueue(queue);
}

function writeQueue(queue: QueuedPatch[]): boolean {
  let ok = true;
  try {
    if (queue.length) localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
    else localStorage.removeItem(QUEUE_KEY);
  } catch {
    // 保存できない環境では列に積めない。積む側(patchTask)が直接送るか止めて知らせる
    ok = false;
  }
  window.dispatchEvent(new CustomEvent(QUEUE_EVENT));
  return ok;
}

function refresh() {
  window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
}

export type PatchResult =
  // task: 別のタブが送り終えた時は応答の中身が無い
  | { ok: true; task?: ApiTask }
  // cancelled: 送る前に取り消されて列から外れた(何も送っていない)
  | { ok: false; queued: boolean; error?: string; cancelled?: boolean };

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

/**
 * 読み直し用の GET。打ち切り・失敗・本文が止まった時は null を返す(例外にしない)。
 * 押す前の照合で本文が止まると、ボタンが押せないまま固まった
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function getJson(url: string): Promise<any | null> {
  try {
    const res = await fetchWithTimeout(url);
    // 削除済みは圏外と見分ける(削除されたカードで「読み直せませんでした」が続き、先へ進めなかった)
    if (res.status === 404) return { notFound: true };
    if (!res.ok) return null;
    return await readBody(res);
  } catch {
    return null;
  }
}

/** 応答の本文を読む。本文が止まっても8秒で諦める(画面の読み直しでも使う) */
export const readJson = (res: Response) => readBody(res);

/** 応答の本文を読む。本文が止まっても8秒で諦める(ヘッダだけ届いて止まると、列全体が止まっていた) */
async function readBody(res: Response): Promise<{ error?: string; task?: ApiTask } | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      res.json().catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), SEND_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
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

/** 列の項目の結果を待っている呼び出し側(patchTask)。項目の番号ごと */
const waiters = new Map<string, (r: PatchResult) => void>();
function settle(qid: string, r: PatchResult) {
  const w = waiters.get(qid);
  if (!w) return;
  waiters.delete(qid);
  w(r);
}

/**
 * タスクの更新を送る。直接は送らず、すべて送信待ちの列に積んで積んだ順に1本で送る。
 * 直接送る経路と列の経路が並ぶと、打ち切った古い更新の再送が、後で成功した新しい操作を上書きした
 * (一覧の移動・詳細の保存・取り消しのどれでも)。列に積むので、行は応答を待たずに動き、圏外でも消えない
 */
export async function patchTask(
  id: string,
  patch: Record<string, unknown>,
  opts: {
    quiet?: boolean;
    undoPatch?: Record<string, unknown>;
    label?: string;
    view?: Record<string, unknown>;
    undoView?: Record<string, unknown>;
    /** 列の末尾が同じタスクの未送信の同じ種類の更新なら、それに重ねる(詳細の自動保存。送信待ちが1件ずつ増えていた) */
    coalesce?: boolean;
  } = {}
): Promise<PatchResult> {
  // 同じタスクへの新しい更新(取り消しを含む)が来たら、古い送信後の重ねを外す(取り消した行が数秒戻らないのを防ぐ)
  for (const [k, v] of inflight) if (v.id === id) inflight.delete(k);
  const qid = (opts.coalesce && coalesceInto(id, patch, opts.label)) ||
    enqueue({ id, patch, undoPatch: opts.undoPatch, label: opts.label, view: opts.view, undoView: opts.undoView });
  if (!qid) return sendWithoutQueue(id, patch);
  const result = new Promise<PatchResult>((resolve) => {
    waiters.set(qid, resolve);
    // 別のタブが送っている間などで結果が返らない時は、送信待ちとして扱う(列には残り、後で送る)
    // ただし列が動いている間(このタブが送っていて、回線が生きている)は待ち続ける(30秒まで)。
    // 遅い回線で前の項目を送っているだけなのに「送信待ちです。つながったら送ります」と出ていた
    const started = Date.now();
    const arm = () =>
      setTimeout(() => {
        const moving =
          flushing && typeof navigator !== "undefined" && navigator.onLine && readQueue().some((q) => q.qid === qid);
        if (moving && Date.now() - started < 30_000) arm();
        else settle(qid, { ok: false, queued: true });
      }, SEND_TIMEOUT_MS + 1500);
    arm();
  });
  void flushQueue();
  const res = await result;
  if (res.ok) {
    refresh();
    // 一覧の再取得が終わる前に行が一瞬戻らないよう、送った値をしばらく重ねる
    // ただし同じタスクの項目が列に残っていれば(取り消しの戻しなど)重ねない。列の見た目を正とする
    // (送信中に取り消した完了が、送り終えた直後に4秒だけ完了の見た目へ戻っていた)
    if (!patch.revert && !readQueue().some((q) => q.id === id)) dropInflight(addInflight(id, patch), 4000);
    return res;
  }
  if (res.cancelled) {
    refresh();
    return res;
  }
  if (!res.queued) {
    showToast({ text: `更新できませんでした: ${jaError(res.error ?? "")}`, tone: "error" });
    refresh();
    return res;
  }
  // 完了・予定変更・移動は呼び出し側が「送信待ち」付きのトーストを出すので、ここでは重ねない
  if (patch.status !== "done" && !opts.quiet) {
    showToast({ id: "queued", text: "送れなかったため送信待ちにしました。つながったら自動で送ります" });
  }
  return res;
}

/**
 * 列の末尾が同じタスクの同じ種類の未送信の更新なら、それに重ねて番号を返す。
 * 間に別の操作(一覧の完了・移動)が挟まっていれば重ねない(順序を崩さない)
 */
function coalesceInto(id: string, patch: Record<string, unknown>, label?: string): string | null {
  const queue = readQueue();
  const last = queue[queue.length - 1];
  if (!last || last.id !== id || last.kind || last.sending || last.undo || last.maybeSent || last.label !== label) return null;
  // 重ねる前の保存の呼び出し側には「送信待ち」と返す(新しい保存が結果を受け取る)
  settle(last.qid, { ok: false, queued: true });
  return updateQueued(last.qid, { patch: { ...last.patch, ...patch } }) ? last.qid : null;
}

/**
 * 列に積めない端末(容量超過・保存の禁止)での送り方。列が空なら順序は崩れないので直接送る。
 * 列に物が残っていれば、追い越すと古い更新が後から上書きするので止めて知らせる
 */
async function sendWithoutQueue(id: string, patch: Record<string, unknown>): Promise<PatchResult> {
  const stop = (error: string): PatchResult => {
    showToast({ text: error, tone: "error" });
    return { ok: false, queued: false, error };
  };
  if (readQueue().length > 0) {
    return stop("この端末に送信待ちを保存できないため、送れませんでした。先に送信待ちを送ってから操作してください");
  }
  try {
    const res = await sendPatch(id, patch);
    const data = await res.json().catch(() => null);
    if (!res.ok) return stop(`更新できませんでした: ${data?.error ?? `HTTP ${res.status}`}`);
    refresh();
    return { ok: true, task: data?.task };
  } catch {
    return stop("この端末に送信待ちを保存できず、通信もできなかったため送れませんでした。つながってからもう一度操作してください");
  }
}

let flushing = false;

/** 取り消された項目の戻し。逆の更新があればそれを、古い形の完了なら revert を返す */
function inverseOf(item: QueuedPatch): Record<string, unknown> | null {
  if (item.undoPatch) return item.undoPatch;
  const s = item.patch.status;
  return s === "done" || s === "archived" ? { revert: true, from: s } : null;
}

let currentFlush: Promise<void> | null = null;
// 送っている最中に新しく積まれた(終わり際に積んだ物を取りこぼさないよう、もう一周する)
let again = false;

/**
 * 送信待ちを古い順に送り直す。通信できなければ次の機会に回す。複数タブでは1タブだけが送る。
 * 送っている最中なら、その送信の終わりを待てる Promise を返す(週次・Inbox整理が「先に送る」を待てるように)
 */
export function flushQueue(): Promise<void> {
  if (currentFlush) {
    again = true;
    return currentFlush;
  }
  if (readQueue().length === 0) return Promise.resolve();
  currentFlush = (async () => {
    let drained: boolean;
    do {
      again = false;
      drained = await runFlush();
    } while (again && drained && readQueue().length > 0);
  })().finally(() => {
    currentFlush = null;
  });
  return currentFlush;
}

// 直近の送信で、別のタブが送信の役を持っていた(このタブからは送れない)
let otherTabSending = false;
/** このタブが送っている最中か(帯で、送っている間の後ろの項目を「送信待ち」と数えないために使う) */
export function isFlushing(): boolean {
  return flushing;
}

/** 送信待ちが残る理由が「別のタブが送っている」か(帯の文言に使う) */
export function isOtherTabSending(): boolean {
  return otherTabSending;
}

/** 送り切れたら true。途中で止まった・別のタブが送っている時は false */
async function runFlush(): Promise<boolean> {
  const locks = typeof navigator !== "undefined" ? (navigator as Navigator & { locks?: LockManager }).locks : undefined;
  if (locks) {
    let drained = false;
    await locks.request("todo-flush", { ifAvailable: true }, async (lock) => {
      otherTabSending = !lock;
      if (lock) drained = await flushLocked();
    });
    window.dispatchEvent(new CustomEvent(QUEUE_EVENT));
    return drained;
  }
  return flushLocked();
}

async function flushLocked(): Promise<boolean> {
  if (flushing) return false;
  flushing = true;
  let drained = false;
  let sent = 0;
  // 長く待たせた物を送れた時だけ「n件を送りました」と出す(積んですぐ送れた物まで知らせると、圏外かと迷う)
  let staleSent = 0;
  let dropped = 0;
  let lastStale: QueuedPatch | null = null;
  try {
    // このタブはまだ送っていないので、残っている「送信中」は前に落ちた時の名残り。
    // 印を消して先頭から順に送る(後回しにすると古い更新が新しい更新を上書きした)。
    // 送信中に取り消された物は届いたかもしれないので、逆の更新に置き換える
    // 届いたかもしれない物(送信中のまま落ちた・打ち切り)だけ逆の更新にする。届いていない物は外すだけ
    // (届いていない予定変更の逆の更新は、中身の無い更新と「取り消した」の記録を残した)
    writeQueue(
      readQueue().flatMap((q): QueuedPatch[] => {
        if (!q.undo) return [{ ...q, sending: false }];
        if (!q.sending && !q.maybeSent) return [];
        const inverse = inverseOf(q);
        return inverse ? [{ qid: q.qid, id: q.id, patch: inverse, at: q.at, view: q.undoView }] : [];
      })
    );
    for (;;) {
      // 毎回いまの送信待ちから先頭を取る(再送の間に積まれた物・取り消された物を反映する)
      const item = readQueue()[0];
      if (!item) {
        drained = true;
        break;
      }
      updateQueued(item.qid, { sending: true, sendingAt: new Date().toISOString() });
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
          updateQueued(item.qid, { sending: false, stalled: true, ...(timedOut ? { maybeSent: true } : {}) });
        }
        settle(item.qid, { ok: false, queued: true });
        // 応答が無いだけ(回線は生きている)なら、次の周期を待たずに少し後で送り直す
        if (timedOut && typeof navigator !== "undefined" && navigator.onLine) setTimeout(() => void flushQueue(), 3000);
        break;
      }
      if (res.status >= 500) {
        updateQueued(item.qid, { sending: false, stalled: true });
        settle(item.qid, { ok: false, queued: true });
        break;
      }
      if (res.status === 401 || res.status === 403) {
        // ログイン切れは捨てずに止める(ログインし直せば送れる)
        updateQueued(item.qid, { sending: false, stalled: true });
        settle(item.qid, { ok: false, queued: true });
        showToast({ id: "queue-auth", text: "ログインが切れているため送信待ちを送れません。ログインし直してください", tone: "error" });
        break;
      }
      const latest = readQueue().find((q) => q.qid === item.qid);
      if (!res.ok) {
        // 4xx は再送しても通らない(削除済み・検証エラー等)。待っている呼び出し側があればそちらが知らせる。
        // 後から送った物は、何が消えたかを添えて知らせる
        const error = (await readBody(res))?.error ?? `HTTP ${res.status}`;
        if (waiters.has(item.qid)) settle(item.qid, { ok: false, queued: false, error });
        else {
          showToast({ text: `送信待ちの${item.label ?? "更新"}を送れず破棄しました: ${jaError(error)}`, tone: "error" });
          window.dispatchEvent(new CustomEvent(QUEUE_DROPPED_EVENT, { detail: { id: item.id, error: jaError(error), label: item.label } }));
        }
        // 別のタブで押した操作なら、そのタブにも捨てたことを伝える(列から消えただけで「送れた」と受け取っていた)
        recordDropped({ qid: item.qid, id: item.id, error: jaError(error), label: item.label });
        if (item.kind === "create") restoreDraft(String(item.patch.quick ?? ""));
      } else if (waiters.has(item.qid)) {
        const data = await readBody(res);
        settle(item.qid, { ok: true, task: data?.task });
      } else if (!latest?.undo) {
        // 打ち切りの後に送れた: 「送信待ちです」のトーストを残さない(「送りました」と食い違っていた)
        dismissSentToast(item.label, item.qid);
      }
      if (res.ok && latest?.undo && item.kind !== "create") {
        // 再送中に取り消された: 送り終えたので、逆の更新を送る(完了は revert。状態が違えば台帳は何もしない)。
        // 列の末尾でなくこの項目の位置に置く(末尾に置くと、後に積んだ完了を打ち消した)
        const inverse = inverseOf(item);
        if (inverse) {
          replaceQueued(item.qid, {
            id: item.id,
            patch: inverse,
            label: item.label ? `${item.label}の取り消し` : undefined,
            view: item.undoView,
          });
          sent++;
          continue;
        }
      }
      updateQueued(item.qid, null);
      // 捨てた物は「送りました」に数えない。待たせたと言えるのは、帯に出る長さ(9.5秒)を待たせた物だけ
      // (遅いだけの回線で、一度も送信待ちを見ていないのに「送りました」が出ていた)
      if (res.ok) {
        sent++;
        // 一度送れなかった物(帯に「送信待ち」と出た物)だけ数える
        // (遅いだけの回線で、列の後ろで順番を待っただけの物まで「送りました」と出ていた)
        if (latest?.stalled || item.stalled) {
          staleSent++;
          lastStale = item;
        }
      } else {
        dropped++;
      }
    }
  } finally {
    flushing = false;
    // 止まった項目の後ろで結果を待っている呼び出し側にも、送信待ちのままだと返す(打ち切りまで待たせない)
    if (!drained) {
      // 止まった時に列に残った物はすべて帯に出る。送れた時に「送信待ちだった」と数えるため印を付ける
      const rest = readQueue();
      if (rest.some((q) => !q.stalled)) writeQueue(rest.map((q) => ({ ...q, stalled: true })));
      for (const q of rest) settle(q.qid, { ok: false, queued: true });
    }
  }
  if (staleSent > 0 && readQueue().length === 0) {
    const one = staleSent === 1 ? lastStale : null;
    // 送れたのが完了1件なら、その場で取り消せるようにする(「送信待ちです…取り消す」が取り消し無しに置き換わっていた)
    // 戻し方の無い完了(判断待ちから完了した物など)には付けない
    if (one && one.label?.endsWith("の完了") && one.patch.status === "done" && one.undoPatch) {
      const raw = String(one.undoView?.title ?? one.view?.title ?? "");
      const title = raw ? `「${raw.length > 18 ? `${raw.slice(0, 18)}…` : raw}」` : one.label.replace(/の完了$/, "");
      showToast({
        id: "complete",
        text: `${title}の完了を送りました`,
        action: {
          label: "取り消す",
          // 押した後の結果を知らせる(押しても何も出ず、戻ったか分からなかった)
          run: () => {
            showToast({ id: "complete", text: `${title}の完了を取り消しています…` });
            void patchTask(one.id, one.undoPatch!, { view: one.undoView, label: `${one.label}の取り消し` }).then((r) =>
              showToast({
                id: "complete",
                text: r.ok ? `${title}の完了を取り消しました` : r.queued ? `${title}の取り消しは送信待ちです` : `${title}の完了を取り消せませんでした`,
                tone: r.ok || r.queued ? undefined : "error",
              })
            );
          },
        },
      });
    } else {
      showToast({ text: `送信待ちだった更新${staleSent}件を送りました` });
    }
  }
  if (sent + dropped > 0) refresh();
  return drained;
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
export function applyQueued(tasks: ApiTask[], opts: { restore?: boolean } = {}): ApiTask[] {
  const queue = [...readQueue(), ...inflight.values()];
  if (queue.length === 0) return tasks;
  // 完了の取り消しを送る前の行は、取り直した一覧に無い(台帳では完了のまま)。積む時に添えた元の行を足す。
  // 検索・タグの一覧には足さない(条件に合うか分からない)
  // 元の行: 取り消しの戻し(revert)に添えた view と、送信中に取り消した完了に添えた undoView
  const backRow = (q: (typeof queue)[number]): Record<string, unknown> | null => {
    if ("view" in q && q.view) return q.view as Record<string, unknown>;
    if ("undo" in q && q.undo && "undoView" in q && q.undoView) return q.undoView as Record<string, unknown>;
    return null;
  };
  const restored: ApiTask[] = [];
  if (opts.restore) {
    for (const q of queue) {
      const row = backRow(q);
      // 同じタスクは1行だけ(戻しが2件積まれると、同じ行が2つ出ていた)
      if (row && typeof row.id === "string" && !tasks.some((t) => t.id === q.id) && !restored.some((t) => t.id === q.id)) {
        restored.push(row as unknown as ApiTask);
      }
    }
  }
  // 戻した行は元の並びの位置に差し込む(末尾だと見つからず、先頭だと送り終えた後に元の位置へ飛んだ)。
  // 一覧は作った日時の新しい順(ホームはグループの中で並べ直す)。自分より古い最初の行の前に置く
  const merged = [...tasks];
  for (const r of restored) {
    const at = merged.findIndex((t) => t.createdAt < r.createdAt);
    merged.splice(at < 0 ? merged.length : at, 0, r);
  }
  return merged.map((t) => {
    let next = t;
    for (const q of queue) {
      if (q.id !== t.id || ("kind" in q && q.kind === "create")) continue;
      // 送信中に取り消した完了は、送り終えて戻すまで元の行の見た目を重ねる(行が数秒消えていた)
      if ("undo" in q && q.undo) {
        if ("undoView" in q && q.undoView) next = { ...next, ...(q.undoView as Partial<ApiTask>) };
        continue;
      }
      // 完了の取り消しは中身から戻り先が分からないので、積む時に添えた見た目を重ねる(無ければ重ねない)
      if (q.patch.revert) {
        if ("view" in q && q.view) next = { ...next, ...(q.view as Partial<ApiTask>) };
        continue;
      }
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
): Promise<{ status: number; tasks: ApiTask[] | null; offline: boolean; projected?: ProjectedRecurrence[] }> {
  try {
    const res = await fetch(url);
    if (!res.ok) return { status: res.status, tasks: null, offline: false };
    const data = await res.json();
    try {
      localStorage.setItem(CACHE_PREFIX + url, JSON.stringify(data.tasks));
    } catch {
      // 容量超過などは無視(キャッシュはおまけ)
    }
    // 繰り返しの先の回(#473)は、つながっている時だけ出す(保存しない。点線の目安なので)
    return { status: res.status, tasks: data.tasks, offline: false, projected: data.projected };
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
  // 取り消しの印が付いていない一番新しい物に当てる。印の付いた1件目に当てると、
  // 続けて押した2件目の取り消しが効かず、完了・予定変更が台帳に残った
  const same = readQueue().filter((q) => q.id === id && JSON.stringify(q.patch) === key);
  const item = same.filter((q) => !q.undo).pop();
  // 既に取り消しの印が付いた物しか無ければ、取り消しは進行中。戻しをもう1件積まない
  if (!item) return same.length > 0;
  if (item.sending) {
    updateQueued(item.qid, { undo: true });
  } else if (item.maybeSent) {
    // 打ち切りで積んだ物は台帳に届いているかもしれない。同じ位置で逆の更新に差し替える
    // (届いていなければ逆の更新は何も変えない。完了の revert は状態が違えば台帳が無視する)
    const inverse = inverseOf(item);
    if (inverse) {
      replaceQueued(item.qid, { id, patch: inverse, label: item.label ? `${item.label}の取り消し` : undefined, view: item.undoView });
      void flushQueue();
    } else {
      updateQueued(item.qid, null);
      settle(item.qid, { ok: false, queued: false, cancelled: true });
    }
  } else {
    updateQueued(item.qid, null);
    settle(item.qid, { ok: false, queued: false, cancelled: true });
  }
  return true;
}

// 直近6秒に完了したタスク。続けて完了したら1枚のトーストにまとめ、取り消しは全件に効かせる
type RecentDone = { task: ApiTask; result: Promise<PatchResult>; queued?: boolean; settled?: boolean; undone?: boolean };
let recentDone: RecentDone[] = [];
// 結果がまだ返っていない完了(6秒の束の窓を過ぎても、送信中の物はトーストに含め続ける)
let unsettledDone: RecentDone[] = [];
// 送信待ちに回った完了。列に残る間は束に含め続ける(次の完了を押すと、前の完了を取り消す手段が消えていた)
let queuedDoneEntries: RecentDone[] = [];
function queuedDone(): RecentDone[] {
  const queue = readQueue();
  queuedDoneEntries = queuedDoneEntries.filter(
    (r) => !r.undone && queue.some((q) => q.id === r.task.id && q.patch.status === "done" && !q.undo)
  );
  return queuedDoneEntries;
}
let recentTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * 完了にして「取り消す」付きのトーストを出す(モバイルの1タップ完了用)。
 * 応答を待たずにトーストを出す。行は送信中の更新として先に消える(電波が弱くても押した手応えを返す)
 */
export async function completeWithUndo(task: ApiTask) {
  // 判断待ちを完了すると、未回答の質問は取り下げられて戻らない(取り消しても Todo に戻るだけ)。
  // 確かめてから完了し、取り消しの無いトーストで伝える(一覧の移動・詳細の状態チップと同じ扱い)
  if (task.status === "waiting") {
    if (!confirm("未回答の質問を取り下げて完了にしますか?(取り下げた質問は戻せません)")) return;
    lastQuickDoneAt = Date.now();
    const name = task.title.length > 18 ? `${task.title.slice(0, 18)}…` : task.title;
    const pending = patchTask(task.id, { status: "done" }, { quiet: true, label: `#${task.seq} の完了` });
    await toastUntilSettled("complete", `「${name}」を完了にしました。未回答の質問は取り下げました(戻せません)`, pending);
    return;
  }
  lastQuickDoneAt = Date.now();
  // 取り消した時に一覧へ戻す見た目(戻りの更新が送れるまで、行がどこにも出なかった)
  const backView = { ...task, completedAt: null } as unknown as Record<string, unknown>;
  const result = patchTask(
    task.id,
    { status: "done" },
    { undoPatch: { revert: true, from: "done" }, undoView: backView, label: `#${task.seq} の完了` }
  );
  const entry: RecentDone = { task, result };
  unsettledDone = [...unsettledDone, entry];
  recentDone = [...recentDone.filter((r) => r.task.id !== task.id), entry];
  if (recentTimer) clearTimeout(recentTimer);
  recentTimer = setTimeout(() => {
    recentDone = [];
  }, 6000);
  const batch = recentDone;
  // list: 出す束。結果が返って出し直す時は、その時点の束(後から続けて完了した物を含む)を渡す
  const toast = (list: RecentDone[] = batch) => {
    // 番号だけでは何を完了したか分からないので、直近のタイトルを出す
    const latest = list[list.length - 1].task;
    const name = latest.title.length > 18 ? `${latest.title.slice(0, 18)}…` : latest.title;
    const queued = list.some((r) => r.queued);
    showToast({
      id: "complete",
      text:
        (list.length > 1 ? `「${name}」ほか${list.length - 1}件を完了にしました` : `「${name}」を完了にしました`) +
        (queued ? "(送信待ち)" : ""),
      // 結果が返るまでは消さない(応答が遅いと、打ち切りまでの間に取り消す手段が無かった)
      sticky: list.some((r) => !r.settled && !r.queued),
      action: {
        label: list.length > 1 ? "すべて取り消す" : "取り消す",
        run: () => {
          recentDone = [];
          for (const r of list) r.undone = true;
          // 完了の応答を待ってから戻すので、遅い回線では時間がかかる。押せたことをすぐ見せる。
          // 結果は別の id で出す(その間に別のタスクを完了した時の「取り消す」を上書きしない)
          const latest = list[list.length - 1].task;
          const label = latest.title.length > 18 ? `${latest.title.slice(0, 18)}…` : latest.title;
          showToast({ id: "complete-result", text: `「${label}」の完了を取り消しています…`, sticky: true });
          // 送信中・届いたかもしれない完了は、送り終えてから台帳を戻す。言い切らずにそう伝える(移動の取り消しと揃える)
          const inFlight = list.some((r) =>
            readQueue().some(
              (q) => q.id === r.task.id && q.patch.status === "done" && !q.undo && (q.sending || q.maybeSent)
            )
          );
          const undone = list.map((r) =>
            // 列に残っていれば外す(送信中・届いたかもしれない物は、同じ位置で逆の更新に差し替わる)。
            // 送り終えていれば、直前の状態へ戻す更新を列の後ろに積む(列は1本なので、完了より先に届かない)
            dequeue(r.task.id, { status: "done" })
              ? Promise.resolve(true)
              : r.result.then(async (res): Promise<boolean> => {
                  if (!res.ok && !res.queued) return false;
                  const back = await patchTask(
                    r.task.id,
                    { revert: true, from: "done" },
                    { quiet: true, label: `#${r.task.seq} の完了の取り消し`, view: { ...r.task, completedAt: null } as unknown as Record<string, unknown> }
                  );
                  return back.ok || (!back.ok && back.queued);
                })
          );
          void Promise.all(undone).then((oks) => {
            window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
            showToast(
              oks.every(Boolean)
                ? {
                    id: "complete-result",
                    text:
                      (list.length > 1 ? `「${label}」ほか${list.length - 1}件の完了を` : `「${label}」の完了を`) +
                      (inFlight ? "元に戻します(送信中の分を送り終えてから台帳も戻します)" : "取り消しました"),
                  }
                : {
                    id: "complete-result",
                    text: list.length > 1 ? `「${label}」ほかの完了を取り消せなかった物があります` : `「${label}」の完了を取り消せませんでした`,
                    tone: "error",
                  }
            );
          });
          window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
        },
      },
    });
  };
  // 束の窓の物に、まだ結果の返っていない物・送信待ちの完了を足す(窓が切れた後の出し直しで、送信中の最後の1件が消えていた)
  const current = () => {
    const all: RecentDone[] = [];
    for (const r of [...queuedDone(), ...unsettledDone, ...recentDone]) if (!all.includes(r)) all.push(r);
    return all.filter((r) => !r.undone);
  };
  // 応答を待たずに出す(電波が弱くても、押した手応えをすぐ返す)
  toast(current());
  const res = await result;
  entry.settled = true;
  unsettledDone = unsettledDone.filter((r) => r !== entry);
  // 送れたら、いつもの長さで出し直す(結果待ちの間は消さずに出していた)
  // 取り消した後は出し直さない。続けて完了した束があれば、その時点の束で出す
  // (古い束で出し直し、2件目を戻す手段が消えていた)
  // 束の窓の物に、まだ結果の返っていない物を足す(窓が切れた後の出し直しで、送信中の最後の1件が消えていた)
  if (res.ok && !entry.undone) {
    if (recentDone.includes(entry)) toast(current());
    else if (recentDone.length === 0) toast(current().length > 0 ? [...current(), entry] : [entry]);
  }
  if (!res.ok && res.queued && entry.undone) return;
  if (!res.ok && res.queued) {
    // 送信待ちに回ったら、同じトーストを「送信待ち」付きに差し替える。
    // 8秒の打ち切りで回った時は最初のトーストが消えているので、この1件の取り消し付きで出し直す
    entry.queued = true;
    queuedDoneEntries = [...queuedDoneEntries.filter((r) => r !== entry), entry];
    if (recentDone.includes(entry)) toast(current());
    else {
      const name = task.title.length > 18 ? `${task.title.slice(0, 18)}…` : task.title;
      // 同じく送信待ちに残る完了もまとめて取り消せるようにする(止まった項目の後ろで続けて完了すると、最後の1件しか戻せなかった)
      const others = readQueue().filter(
        (q) => q.id !== task.id && !q.kind && !q.undo && q.patch.status === "done" && Object.keys(q.patch).length === 1
      );
      showToast({
        id: "complete",
        text:
          others.length > 0
            ? `「${name}」ほか${others.length}件の完了は送信待ちです。つながったら送ります`
            : `「${name}」の完了は送信待ちです。つながったら送ります`,
        action: {
          label: others.length > 0 ? "すべて取り消す" : "取り消す",
          run: () => {
            for (const q of others) dequeue(q.id, { status: "done" });
            if (dequeue(task.id, { status: "done" })) window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
            else void patchTask(task.id, { revert: true, from: "done" }, { view: backView, label: `#${task.seq} の完了の取り消し` });
            window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
          },
        },
      });
    }
  } else if (!res.ok && !res.queued) {
    // 送れなかった(検証エラー等)時は、完了のトーストを消す(失敗のトーストが上に出る)
    recentDone = recentDone.filter((r) => r !== entry);
    window.dispatchEvent(new CustomEvent(TOAST_DISMISS_EVENT, { detail: { id: "complete" } }));
  }
}

/**
 * 予定日を今日より先へ動かすと、台帳は作業中を解いて Todo に戻し、占有も外す(#275)。その場面かを、送る前に見る。
 * 27回目: 黙って解いていた。「取り消す」も予定日しか戻さず、作業中と占有は消えたままだった
 */
export function defersDoing(task: ApiTask, date: string | null | undefined): boolean {
  return task.status === "doing" && !!date && date !== task.scheduledDate && date > new Date().toLocaleDateString("sv-SE");
}

/** AIが占有して作業しているか(占有は24時間で切れる。lib/transitions.ts の claimActive と同じ) */
export const heldByAi = (task: ApiTask) =>
  !!task.claimedBy?.startsWith("ai:") && !!task.claimedAt && Date.now() - new Date(task.claimedAt).getTime() < 24 * 60 * 60 * 1000;

/**
 * 作業中を解く前に確かめる。AIが作業している物は、動かすと占有が外れ、ほかのAIが拾えるようになるため、押す前に聞く。
 * 動かしてよければ true。人間の作業中は聞かず、トーストで知らせる
 */
export function confirmDefer(task: ApiTask, date: string | null | undefined): boolean {
  if (!defersDoing(task, date) || !heldByAi(task)) return true;
  return confirm(`「${task.title}」はAIが作業中です。先へ動かすと作業中を解き、AIの占有も外れます。動かしますか?`);
}

/** 締切が新しいやる日より前なら、締切もやる日に合わせる(予定だけ動かして締切超過に残り続けないように) */
export const dueFollows = (t: ApiTask, date: string): { dueDate?: string } =>
  t.dueDate && t.dueDate < date ? { dueDate: date } : {};

/**
 * 予定を締切より後へ動かす時に送る、締切の欄とその記録(#1021)。揃えない時は空。
 * 台帳も人間の更新では締切を揃えるが、呼ぶ側が送ると、取り消しで締切も戻せ、知らせに「締切も変更」と書ける
 */
export function dueFollowPatch(t: ApiTask, date: string | null | undefined): { dueDate?: string; note?: string; noteKey?: string } {
  const f = date ? dueFollows(t, date) : {};
  if (!f.dueDate) return {};
  return {
    dueDate: f.dueDate,
    note: `📅 予定を動かしたため締切を ${f.dueDate.slice(5).replace("-", "/")} に変更`,
    noteKey: `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
  };
}

/** 揃えた締切を取り消しで戻す欄(#1021。揃えていなければ空) */
export const dueFollowBack = (t: ApiTask, follows: { dueDate?: string; noteKey?: string }): Record<string, unknown> =>
  follows.dueDate
    ? {
        dueDate: t.dueDate ?? null,
        note: `📅 締切の変更を取り消した(${t.dueDate ? t.dueDate.slice(5).replace("-", "/") : "締切なし"} に戻した)`,
        noteKey: `${follows.noteKey}u`,
      }
    : {};

/**
 * 一覧から予定日(やる日)を動かす。過ぎた締切もやる日に揃え、その旨をコメントに残す。
 * 行が別のグループへ移って視界から消えるので、行き先と「取り消す」をトーストで出す
 */
export async function rescheduleTask(
  task: ApiTask,
  date: string,
  destination?: string,
  /** ホームの一覧から動かした時は、押した行の次の行を押した所に残す(#1549。画面が明日の欄へ飛んでいた) */
  opts: { holdNext?: boolean } = {}
) {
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
  if (!confirmDefer(task, date)) return;
  // 確かめで止めた時は行が動かないので、残す働きはここから始める
  const hold = opts.holdNext ? holdNextRow(task.id) : null;
  const undoes = defersDoing(task, date);
  const back: Record<string, unknown> = {
    scheduledDate: task.scheduledDate ?? null,
    // 人間の作業中は「取り消す」で作業中にも戻す。AIの占有は人間の操作では戻せないので、状態は戻さない
    ...(undoes && !heldByAi(task) ? { status: "doing" } : {}),
    ...(follows.dueDate
      ? {
          dueDate: task.dueDate ?? null,
          note: `📅 締切の変更を取り消した(${task.dueDate ? md(task.dueDate) : "締切なし"} に戻した)`,
          noteKey: `${noteKey}u`,
        }
      : {}),
  };
  const pending = patchTask(task.id, patch, {
    quiet: true,
    undoPatch: back,
    // 送信中に取り消した時、戻しを送るまで元の行を見せる(行が10秒ほど消えていた)
    undoView: { ...task } as unknown as Record<string, unknown>,
    label: `#${task.seq} の予定変更`,
  });
  const name = task.title.length > 14 ? `${task.title.slice(0, 14)}…` : task.title;
  const base = `「${name}」を${destination ? `「${destination}」へ` : `${md(date)} に`}移しました${follows.dueDate ? "(締切も変更)" : ""}${undoes ? (heldByAi(task) ? "。作業中を解き、AIの占有も外しました" : "。作業中を解いて Todo にしました") : ""}`;
  await toastUntilSettled("reschedule", base, pending, () => {
    // 列に残っていれば外す(送信中・届いたかもしれない物は逆の更新に差し替わる)。送り終えていれば戻す
    void undoChange(task, patch, back, "reschedule", name);
  });
  hold?.settle();
}

/**
 * タイムラインの予定の時刻を置く・動かす・長さを変える・外す(24回目)。
 * 以前は列を通さず直接送り、トーストも取り消しも無かった(× の押し損ねで時刻が黙って消え、圏外では黙って戻った)。
 * 一覧の移動と同じく列に積み、「取り消す」付きのトーストを出す。
 * 予定日は台帳が時間枠の日にそろえるので、戻す時は予定日と見積もりも元の値で送る
 */
export async function changeBlock(task: ApiTask, start: string | null, end: string | null) {
  const hm = (iso: string) => iso.slice(11, 16).replace(/^0/, "");
  const md = (iso: string) => `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}`;
  const span = (s: string, e: string | null) => `${hm(s)}–${e ? hm(e) : ""}`;
  // 時刻を先の日へ動かすと、予定日もその日にそろい、作業中を解く(#275)
  const day = start ? start.slice(0, 10) : null;
  // 締切より後の日へ置いたら、締切も揃える(#1021)
  const follows = dueFollowPatch(task, day);
  const patch: Record<string, unknown> = start
    ? { timeBlockStart: start, timeBlockEnd: end ?? "", ...follows }
    : { timeBlockStart: "", timeBlockEnd: "" };
  if (!confirmDefer(task, day)) return;
  const undoes = defersDoing(task, day);
  const back: Record<string, unknown> = {
    timeBlockStart: task.timeBlockStart ?? "",
    timeBlockEnd: task.timeBlockEnd ?? "",
    scheduledDate: task.scheduledDate ?? "",
    ...(undoes && !heldByAi(task) ? { status: "doing" } : {}),
    ...(task.estimateMin !== null && task.estimateMin !== undefined ? { estimateMin: task.estimateMin } : {}),
    ...dueFollowBack(task, follows),
  };
  const before = task.timeBlockStart;
  const pending = patchTask(task.id, patch, {
    quiet: true,
    undoPatch: back,
    undoView: { ...task } as unknown as Record<string, unknown>,
    label: `#${task.seq} の時刻`,
  });
  const name = task.title.length > 14 ? `${task.title.slice(0, 14)}…` : task.title;
  const otherDay = !!(start && before && start.slice(0, 10) !== before.slice(0, 10));
  const text = !start
    ? `「${name}」の時刻${before ? `(${span(before, task.timeBlockEnd)})` : ""}を外しました`
    : !before
      ? `「${name}」を ${otherDay ? `${md(start)} ` : ""}${span(start, end)} に置きました`
      : `「${name}」を ${otherDay ? `${md(start)} ` : ""}${span(start, end)} にしました(元は ${otherDay ? `${md(before)} ` : ""}${span(before, task.timeBlockEnd)})`;
  const note = `${follows.dueDate ? `(締切も ${md(follows.dueDate)} に変更)` : ""}${undoes ? (heldByAi(task) ? "。作業中を解き、AIの占有も外しました" : "。作業中を解いて Todo にしました") : ""}`;
  await toastUntilSettled("block", `${text}${note}`, pending, () => {
    void undoChange(task, patch, back, "block", name);
  });
}

/**
 * 「空きに詰める」の下書きをまとめて置く(#346)。1件ずつ列に積み、トーストは1枚にまとめる。
 * 「取り消す」は全件を元に戻す(戻し方は changeBlock と同じ。予定日と見積もりも元の値で送る)
 */
export async function placeBlocks(items: { task: ApiTask; start: string; end: string }[]) {
  if (items.length === 0) return;
  const runs = items.map(({ task, start, end }) => {
    // 締切より後の日に置いたら、締切も揃え、取り消しで戻す(#1021)
    const follows = dueFollowPatch(task, start.slice(0, 10));
    const patch: Record<string, unknown> = { timeBlockStart: start, timeBlockEnd: end, ...follows };
    const back: Record<string, unknown> = {
      timeBlockStart: task.timeBlockStart ?? "",
      timeBlockEnd: task.timeBlockEnd ?? "",
      scheduledDate: task.scheduledDate ?? "",
      ...(task.estimateMin !== null && task.estimateMin !== undefined ? { estimateMin: task.estimateMin } : {}),
      ...dueFollowBack(task, follows),
    };
    const pending = patchTask(task.id, patch, {
      quiet: true,
      undoPatch: back,
      undoView: { ...task } as unknown as Record<string, unknown>,
      label: `#${task.seq} の時刻`,
    });
    return { task, patch, back, pending };
  });
  const hm = (iso: string) => iso.slice(11, 16).replace(/^0/, "");
  const first = items.reduce((a, b) => (a.start <= b.start ? a : b)).start;
  const last = items.reduce((a, b) => (a.end >= b.end ? a : b)).end;
  // 1件でも送信待ちに回れば「(送信待ち)」、送れない物があればトーストを消す(失敗のトーストが上に出る)
  const settled = Promise.all(runs.map((r) => r.pending)).then(
    (results): PatchResult => results.find((r) => !r.ok && !r.queued) ?? results.find((r) => !r.ok) ?? { ok: true }
  );
  await toastUntilSettled("fill", `${items.length}件を ${hm(first)}–${hm(last)} に置きました`, settled, () => {
    void undoBlocks(runs);
  });
}

/** 「空きに詰める」の取り消し。1件ずつ列から外すか戻す更新を送り、結果はトースト1枚で知らせる */
async function undoBlocks(runs: { task: ApiTask; patch: Record<string, unknown>; back: Record<string, unknown> }[]) {
  const id = "fill";
  showToast({ id, text: `${runs.length}件を元に戻しています…`, sticky: true });
  const results = await Promise.all(
    runs.map((r): Promise<PatchResult> =>
      dequeue(r.task.id, r.patch)
        ? Promise.resolve({ ok: true })
        : patchTask(r.task.id, r.back, { quiet: true, label: `#${r.task.seq} の取り消し` })
    )
  );
  refresh();
  if (results.every((r) => r.ok)) showToast({ id, text: `${runs.length}件を元に戻しました` });
  else if (results.some((r) => !r.ok && r.queued)) showToast({ id, text: `${runs.length}件を元に戻す更新は送信待ちです。つながったら送ります` });
  else window.dispatchEvent(new CustomEvent(TOAST_DISMISS_EVENT, { detail: { id } }));
}

/**
 * 移動・予定変更の取り消し。列に残っていれば外し、送り終えていれば戻す更新を送る。
 * 送る間は「取り消しています…」を出し、結果を知らせる(押すとトーストが消え、何秒も何も出なかった)
 */
async function undoChange(
  task: ApiTask,
  patch: Record<string, unknown>,
  back: Record<string, unknown>,
  id: string,
  name: string
) {
  // 送信中・届いたかもしれない物は、送り終えてから台帳を戻す。そう言い添える(言い切ると、戻しが捨てられた時に食い違う)
  const key = JSON.stringify(patch);
  const inFlight = readQueue().some((q) => q.id === task.id && JSON.stringify(q.patch) === key && (q.sending || q.maybeSent));
  if (dequeue(task.id, patch)) {
    window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
    showToast({ id, text: inFlight ? `「${name}」を元に戻します(送信中の分を送り終えてから台帳も戻します)` : `「${name}」を元に戻しました` });
    return;
  }
  showToast({ id, text: `「${name}」を元に戻しています…`, sticky: true });
  const res = await patchTask(task.id, back, { quiet: true, label: `#${task.seq} の取り消し` });
  if (res.ok) showToast({ id, text: `「${name}」を元に戻しました` });
  else if (res.queued) showToast({ id, text: `「${name}」を元に戻す更新は送信待ちです。つながったら送ります` });
  else window.dispatchEvent(new CustomEvent(TOAST_DISMISS_EVENT, { detail: { id } }));
}

/**
 * 応答を待たずにトーストを出し、結果が返ったら付け直す(電波が弱くても押した手応えをすぐ返す)。
 * 送信待ちに回ったら「(送信待ち)」を付け、送れなかった(検証エラー等)時は消す。取り消した後は出し直さない
 */
async function toastUntilSettled(id: string, text: string, pending: Promise<PatchResult>, undo?: () => void) {
  let undone = false;
  const show = (suffix: string) =>
    showToast({
      id,
      text: `${text}${suffix}`,
      ...(undo
        ? {
            action: {
              label: "取り消す",
              run: () => {
                undone = true;
                undo();
              },
            },
          }
        : {}),
    });
  show("");
  const result = await pending;
  if (undone) return;
  if (!result.ok && result.queued) show("(送信待ち)");
  else if (!result.ok) window.dispatchEvent(new CustomEvent(TOAST_DISMISS_EVENT, { detail: { id } }));
}

/**
 * 一覧からステータスを移す(完了以外)。行が別のグループへ移って視界から消えるので、
 * 行き先と「取り消す」をトーストで出す。他者待ちは待ち相手も一緒に入れる
 */
export async function moveStatus(task: ApiTask, status: string, waitingFor?: string) {
  // 他者待ちは「Todo + 待ち相手」で持つ(lib/place.ts)。待ちにする時は Todo と相手を送る
  const toWaiting = status === "waiting_ext";
  const patch: Record<string, unknown> = {
    status: toWaiting ? "todo" : status,
    ...(waitingFor !== undefined ? { waitingFor } : {}),
  };
  // 他者待ちから動かすと待ち相手は消える(台帳の規則)。戻す時は相手ごと戻す
  const back: Record<string, unknown> = {
    status: task.status,
    ...(waitingFor !== undefined || isWaitingOn(task) ? { waitingFor: task.waitingFor ?? "" } : {}),
  };
  const pending = patchTask(task.id, patch, {
    quiet: true,
    // 判断待ちからの移動は戻せない(質問は取り下げ済み)ので、逆の更新を持たせない
    ...(task.status === "waiting" ? {} : { undoPatch: back, undoView: { ...task } as unknown as Record<string, unknown> }),
    label: `#${task.seq} の移動`,
  });
  const name = task.title.length > 14 ? `${task.title.slice(0, 14)}…` : task.title;
  const where = toWaiting ? `待ち(${waitingFor})` : `${STATUS_LABELS[status] ?? status}${waitingFor ? `(${waitingFor})` : ""}`;
  // 判断待ちから動かすと、未回答の質問は取り下げられて戻らない(判断待ちには質問からしか入れない)。
  // 押しても失敗する「取り消す」は出さず、戻せないことを伝える
  if (task.status === "waiting") {
    await toastUntilSettled("move", `「${name}」を${where}へ移しました。未回答の質問は取り下げました(戻せません)`, pending);
    return;
  }
  // 待ちは日付の欄から外れるので、行き先を添える(消えたように見えた。#237)
  const goes = toWaiting ? "。ホームの一番下と「待ち」の一覧に出ます" : "";
  await toastUntilSettled("move", `「${name}」を${where}へ移しました${goes}`, pending, () => {
    void undoChange(task, patch, back, "move", name);
  });
}

/** 送信待ちに残っている、このタスクの操作の名前(「#80 の予定変更」など) */
export function queuedLabels(id: string): string {
  const labels = readQueue()
    .filter((q) => q.id === id)
    .map((q) => q.label ?? "更新");
  return [...new Set(labels)].join("・") || "更新";
}

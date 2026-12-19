"use client";

import { useEffect, useRef, useState } from "react";
import { parseQuickInput } from "@/lib/quickparse";
import { todayLocal } from "./dates";
import { actorInfo, clientAliases, STATUS_LABELS } from "./types";
import { PHONE_MQ } from "./phone";
import { hintBasisText, type EstimateHint } from "@/lib/estimateHintRules";

export const REFRESH_EVENT = "todo:refresh";
/** スマホでタイムラインの空いた所を押した時に、その日・時刻を入れた追加の画面を開く合図 */
export const QUICKADD_AT_EVENT = "todo:quickadd-at";

/** スマホの幅か(追加の画面はスマホだけにある) */
export function isPhoneWidth(): boolean {
  return typeof window !== "undefined" && window.matchMedia(PHONE_MQ).matches;
}

/** 追加時に選べる置き場。判断待ちは ask_human 専用、Done は追加時に使わないので外す */
export const ADD_STATUSES = ["inbox", "backlog", "todo", "doing", "waiting_ext"] as const;

/**
 * 実際に入る置き場。サーバーと同じ優先順で決める: 追加先の選択 > Todo。
 * 人間が追加欄で書いた物は、@ai や日付が無くても Todo から始める(#1484。前は Inbox だった)
 */
export function effectiveAddStatus(picked: string | null): string {
  return picked ?? "todo";
}

/** 入力から読み取った内容を短いチップにする(長い発注文でも、何が登録されるかを送る前に見せる) */
export function parsedChips(value: string): string[] {
  if (!value.trim()) return [];
  const p = parseQuickInput(value, todayLocal(), clientAliases());
  const md = (d: string) => d.slice(5).replace("-", "/");
  const chips: string[] = [];
  // `@事業` などで名指しした時は、誰に頼むかまで見せる
  if (p.assigneeType === "ai") chips.push(p.assigneeId ? `${actorInfo(`ai:${p.assigneeId}`).label}へ` : "AIへ");
  if (p.timeBlockStart && p.timeBlockEnd) {
    chips.push(`時間 ${md(p.timeBlockStart.slice(0, 10))} ${p.timeBlockStart.slice(11, 16)}–${p.timeBlockEnd.slice(11, 16)}`);
  } else if (p.scheduledDate) chips.push(`予定 ${md(p.scheduledDate)}`);
  if (p.dueDate) chips.push(`締切 ${md(p.dueDate)}`);
  if (p.priority !== undefined) chips.push(`P${p.priority}`);
  if (p.recur) chips.push("繰り返し");
  for (const t of p.tags) chips.push(`#${t}`);
  if (p.acceptance) chips.push("受け入れ条件あり");
  return chips;
}


export interface AddedInfo {
  id: string;
  seq: number | null;
  status: string;
}

/**
 * クイック記法でタスクを1件追加する。デスクトップの上部入力とモバイルの追加モーダルで共用。
 * 成功時は一覧を再読込させ、追加先を返す。失敗時は利用者向けの日本語メッセージを返す
 */
export async function submitQuickAdd(
  quick: string,
  status: string | null = null,
  waitingFor?: string,
  /** 記法の外で決まる欄(カレンダーで押した時間枠など)。記法に同じ欄があれば記法を優先する */
  extra?: Record<string, unknown>
): Promise<{ ok: true; added: AddedInfo | null } | { ok: false; error: string }> {
  // 端末で識別子を付ける。送れたか分からないまま再送しても、台帳が同じ物と見分けて二重に作らない
  const clientId =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  const body = { ...extra, quick, clientId, ...(status ? { status } : {}), ...(waitingFor ? { waitingFor } : {}) };
  // 記法だけでタイトルが空なら、圏外でも今ここで知らせる(送信待ちに積むと、つながった後に 400 で捨てられていた)
  if (!parseQuickInput(quick, todayLocal(), clientAliases()).title.trim()) {
    return { ok: false, error: "タイトルが空です(記法だけでは登録できません)" };
  }
  const { fetchWithTimeout } = await import("./taskActions");
  try {
    // 応答は8秒で打ち切る(返らない回線で「追加中…」のまま追加欄が使えなくなっていた)。
    // 打ち切った物も同じ clientId で送信待ちに積むので、届いていても台帳は二重に作らない
    const res = await fetchWithTimeout("/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) {
      const data = await res.json();
      window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
      return { ok: true, added: { id: data.task.id, seq: data.task.seq, status: data.task.status } };
    }
    const err = (await res.json().catch(() => null))?.error as string | undefined;
    return {
      ok: false,
      error:
        err === "title is required"
          ? "タイトルが空です(記法だけでは登録できません)"
          : err?.startsWith("invalid dueDate")
            ? "締切の日付が不正です(YYYY-MM-DD / today / tomorrow)"
            : err?.startsWith("invalid scheduledDate")
              ? "予定日の日付が不正です(YYYY-MM-DD / today / tomorrow)"
              : err ?? "追加に失敗しました",
    };
  } catch {
    // 圏外: 送信待ちに積み、つながったら追加する(taskActions は REFRESH_EVENT をここから読むので遅延 import)
    // 打ち切り(応答が無い)の時は回線が生きていることが多いので、すぐ送り直す(次の周期まで待たせない)
    const { enqueueCreate, flushQueue } = await import("./taskActions");
    enqueueCreate(body);
    if (typeof navigator !== "undefined" && navigator.onLine) setTimeout(() => void flushQueue(), 1000);
    return { ok: true, added: null };
  }
}

/** 追加の知らせで、見積りの案(#1539)を待つ上限 */
export const HINT_WAIT_MS = 1500;

/** 追加できたことと置き場を知らせ、「開く」でその場で詳細へ飛べるトーストを出す */
export function toastAdded(added: AddedInfo | null) {
  // taskActions は REFRESH_EVENT をここから読むので、循環を避けて遅延 import する
  if (!added) {
    void import("./taskActions").then(({ showToast }) =>
      showToast({ id: "added", text: "送れなかったため送信待ちにしました。つながったら追加します(番号は追加後に付きます)" })
    );
    return;
  }
  void import("./taskActions").then(async ({ showToast, openTask, getJson, patchTask }) => {
    const text = `#${added.seq} を${STATUS_LABELS[added.status] ?? added.status}に追加しました`;
    // 別ページに飛ぶとPWAでは戻れないので、今の画面の上にモーダルで開く
    const open = { label: "開く", run: () => openTask(added.id) };
    // 見積りの案(#1539)。見積りが無ければ、似たタスクの長さから案を出し、押した時だけ付ける。
    // 案を待ってから1枚だけ出す(後から出し直すと、閉じた・「開く」を押した後に知らせが戻ってくる)。
    // 待つのは HINT_WAIT_MS まで。届かなければ、案の無い知らせを出す
    const hint = await Promise.race([
      getJson(`/api/tasks/${added.id}/estimate-hint`).then((d) => (d?.hint ?? null) as EstimateHint | null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), HINT_WAIT_MS)),
    ]);
    if (!hint) {
      showToast({ id: "added", text, action: open });
      return;
    }
    showToast({
      id: "added",
      text: `${text}。見積りの案 ${hint.minutes}分(${hintBasisText(hint)})`,
      action: {
        label: `${hint.minutes}分を付ける`,
        run: () =>
          void patchTask(added.id, { estimateMin: hint.minutes }, { label: `#${added.seq} の見積り` }).then((r) => {
            if (r.ok) showToast({ id: "added", text: `#${added.seq} に見積り ${hint.minutes}分を付けました`, action: open });
          }),
      },
      action2: open,
    });
  });
}

export default function QuickAdd({ autoFocus = false }: { autoFocus?: boolean } = {}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [focused, setFocused] = useState(false);
  // 追加直後のフィードバック(どこに入ったか見えないと不安になるため)
  const [added, setAdded] = useState<AddedInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 追加先。null は自動(Todo。#1484)。続けて同じ所へ入れられるよう追加後も保持する
  const [picked, setPicked] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // N で焦点を移す処理は KeyNav が持つ(追加欄の無い画面でも、追加の窓を開くため。#213)
  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [autoFocus]);

  // 追加先が他者待ちなら、誰(何)を待つかを聞く(モバイルの追加と同じ)
  const [who, setWho] = useState("");
  // 追加後に本文欄へ焦点を戻す。入力欄が有効に戻ってからでないと焦点が入らない
  const refocus = useRef(false);
  useEffect(() => {
    if (saving || !refocus.current) return;
    refocus.current = false;
    inputRef.current?.focus();
  }, [saving]);
  const submit = async () => {
    const quick = value.trim();
    if (!quick || saving) return;
    const waiting = effectiveAddStatus(picked) === "waiting_ext";
    if (waiting && !who.trim()) {
      void import("./taskActions").then(({ showToast }) =>
        showToast({ id: "quickadd-error", text: "他者待ちに入れるには、誰(何)を待つかを書いてください", tone: "error" })
      );
      return;
    }
    setSaving(true);
    const result = await submitQuickAdd(quick, picked, waiting ? who.trim() : undefined);
    if (result.ok) {
      setValue("");
      setWho("");
      // 手で選んだ追加先はその1件だけに効かせる(モバイルの追加と同じ)
      setPicked(null);
      toastAdded(result.added);
      // 直前の失敗の知らせを消し、続けて打てるよう本文欄へ戻る(待ち相手欄の Enter で追加した時も)
      void import("./taskActions").then(({ TOAST_DISMISS_EVENT }) =>
        window.dispatchEvent(new CustomEvent(TOAST_DISMISS_EVENT, { detail: { id: "quickadd-error" } }))
      );
      // 送信中は入力欄が無効なので、有効に戻った後(下の useEffect)で焦点を移す
      refocus.current = true;
    } else {
      void import("./taskActions").then(({ showToast }) => showToast({ id: "quickadd-error", text: result.error, tone: "error" }));
    }
    setSaving(false);
  };

  return (
    <div className="quick-add-wrap">
      <form
        className="quick-add"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <svg className="qa-icon" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
          <path d="M8 3v10M3 8h10" />
        </svg>
        <input
          ref={inputRef}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={(e) => {
            // IME変換確定のEnterで誤登録しない
            if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault();
          }}
          placeholder="タスクを追加…"
          disabled={saving}
        />
        {!focused && !value && <span className="keycap qa-key">N</span>}
        <select
          className="qa-status"
          value={picked ?? ""}
          onChange={(e) => setPicked(e.target.value || null)}
          aria-label="追加先"
          title="追加先"
          disabled={saving}
        >
          <option value="">自動({STATUS_LABELS[effectiveAddStatus(null)]})</option>
          {ADD_STATUSES.map((s) => (
            <option key={s} value={s}>
              {STATUS_LABELS[s]}
            </option>
          ))}
        </select>
      </form>
      {effectiveAddStatus(picked) === "waiting_ext" && (
        <input
          className="qa-who"
          value={who}
          onChange={(e) => setWho(e.target.value)}
          onKeyDown={(e) => {
            // 本文欄と同じく Enter で追加する(欄が form の外にあるので自分で送る。変換確定の Enter は除く)
            if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder="誰(何)を待つ?(例: 税理士から決算資料)"
          aria-label="待ち相手"
        />
      )}
      {/* 読み取った内容(打ち間違いを追加前に気づけるように。モバイルの追加と同じ) */}
      {parsedChips(value).length > 0 && (
        <div className="mqa-parsed" aria-label="読み取った内容">
          {parsedChips(value).map((c) => (
            <span key={c} className="chip">
              {c}
            </span>
          ))}
        </div>
      )}
      {focused && (
        <p className="qa-hint">
          <span>#タグ</span>
          <span>due:tomorrow</span>
          <span>sched:today</span>
          <span>明日15:00 30分(時間枠)</span>
          <span>@ai(AI委任→Todo直行)</span>
          <span>p1</span>
          <span>every:week(繰り返し)</span>
          <span>ac:受け入れ条件(最後に書く)</span>
        </p>
      )}
      {/\s@ai(\s|$)|^@ai(\s|$)/.test(value) && !/\sac[::]/.test(value) && (
        <p className="qa-ac-hint">ac: で受け入れ条件を書くと、AIの報告を見て判断しやすくなります(任意)</p>
      )}
    </div>
  );
}

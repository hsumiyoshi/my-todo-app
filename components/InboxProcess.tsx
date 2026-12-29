"use client";

import { shortcutKey } from "./keys";
import AttentionBell from "./AttentionBell";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import AutoTextarea from "./AutoTextarea";
import CommentBody from "./CommentBody";
import { REFRESH_EVENT } from "./QuickAdd";
import {
  fetchWithTimeout,
  dueFollowBack,
  dueFollowPatch,
  getJson,
  isModalOpen,
  readJson,
  flushQueue,
  hasQueued,
  OFFLINE_LOADING,
  patchTask,
  QUEUE_EVENT,
  queuedLabels,
  showToast,
} from "./taskActions";
import { actorInfo, clientAliases, STATUS_LABELS, type ApiTask } from "./types";
import { useSettleGuard } from "./useSettleGuard";
import { addDays, todayLocal } from "./dates";
import { stamp } from "./when";
import { parseQuickInput } from "@/lib/quickparse";
import { aiOptionLabel, useAiSessions } from "./useAiSessions";
import { revealAboveBar, useFixedBarHeight, useKeyboardInset } from "./useKeyboardInset";
import { DueChip, SchedChip } from "./RowParts";

type Action = "today" | "todo" | "backlog" | "ai" | "waiting" | "done" | "archive" | "tomorrow" | "date";

const ACTIONS: {
  key: string;
  action: Action;
  label: string;
  primary?: boolean;
  danger?: boolean;
  /** 入力中(キーボード表示中)も1段のバーに残す */
  whileEditing?: boolean;
}[] = [
  { key: "1", action: "today", label: "今日やる", primary: true, whileEditing: true },
  { key: "2", action: "todo", label: "いつでも", whileEditing: true },
  { key: "3", action: "backlog", label: "Backlogへ" },
  { key: "4", action: "ai", label: "AIへ", whileEditing: true },
  { key: "5", action: "waiting", label: "待ち", whileEditing: true },
  // 2分で済む物は、タイトルを直したその場で「済んだ」にする。入力中も残す
  { key: "6", action: "done", label: "済んだ", whileEditing: true },
  { key: "7", action: "archive", label: "Archiveへ", danger: true },
  // 先送り: 明日やる・日付を決める(締切も一緒に決められる。#215)
  { key: "8", action: "tomorrow", label: "明日" },
  { key: "9", action: "date", label: "日付…" },
];

/** 「後で」に回したカード。その日のうちは開き直しても後回しのままにする(D27・#215) */
const SKIP_KEY = "todo:process-skipped";

/**
 * Inbox整理: 1件ずつ「次の行動」を決めて振り分ける(GTDの処理ステップ)。
 * タイトルは次の行動が分かる形にその場で書き直せる。2分で終わる物はやって「済んだ」
 */
export default function InboxProcess() {
  const router = useRouter();
  useKeyboardInset();
  useFixedBarHeight(".process-actions");
  // 未処理のタスク。振り分けた物は外す。「後で」の物は skipped に入れ、残りを裁き終えてから出し直す
  const [queue, setQueue] = useState<ApiTask[] | null>(null);
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const skipLoaded = useRef(false);
  useEffect(() => {
    try {
      const v = JSON.parse(localStorage.getItem(SKIP_KEY) ?? "null") as { date?: string; ids?: string[] } | null;
      if (v?.date === todayLocal() && Array.isArray(v.ids)) setSkipped(new Set(v.ids));
    } catch {
      // 覚えられない端末では、開き直すと後回しが戻る
    }
    skipLoaded.current = true;
  }, []);
  useEffect(() => {
    if (!skipLoaded.current) return;
    try {
      localStorage.setItem(SKIP_KEY, JSON.stringify({ date: todayLocal(), ids: [...skipped] }));
    } catch {
      // 同上
    }
  }, [skipped]);
  const [done, setDone] = useState(0);
  // 入力欄の編集中は判断バーを1段に縮める(キーボードの上に出ても入力欄を隠さない)
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState("");
  const [acceptance, setAcceptance] = useState("");
  const [waitingFor, setWaitingFor] = useState("");
  // 日付…の欄(やる日と締切)と、AIへ の名指し(空 = どのAIでも)
  const [dateVal, setDateVal] = useState("");
  const [dueVal, setDueVal] = useState("");
  const [aiTarget, setAiTarget] = useState("");
  const { sessions: aiSessions } = useAiSessions();
  const [busy, setBusy] = useState(false);
  // 1秒を超えて待つ時だけ「送信中…」を出す(遅い回線で、押した後に何も出ないまま待たされた)
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!busy) {
      setSlow(false);
      return;
    }
    const timer = setTimeout(() => setSlow(true), 1000);
    return () => clearTimeout(timer);
  }, [busy]);
  // 週次レビューから来た時の戻り先(?return=/weekly?step=2)。同一サイト内のパスだけ受け付ける
  const [returnTo, setReturnTo] = useState<string | null>(null);
  useEffect(() => {
    const r = new URLSearchParams(window.location.search).get("return");
    if (r && r.startsWith("/") && !r.startsWith("//")) setReturnTo(r);
  }, []);

  // 電波が無いと fetch が失敗する。「読み込み中…」のまま止めず、取れなかったことを出す
  const [offline, setOffline] = useState(false);
  // 読み込みの連番と、手元の操作(振り分け・取り消し)の連番。後から返った古い応答で並びを巻き戻さない
  // (取り消して戻したカードが消え、振り分け済みのカードが末尾に戻っていた)
  const loadSeq = useRef(0);
  const mutationSeq = useRef(0);
  const queueRef = useRef<ApiTask[] | null>(null);
  const currentIdRef = useRef<string | null>(null);
  // 読めたかを返す。応答・本文は8秒で諦める(「今すぐ送る」の後の読み直しが返らず、全ボタンが固まった)。
  // refreshCurrent: 今のカードも新しい値に入れ替える(「今すぐ送る」の後だけ)。
  // ふだんの裏の読み直しでは今のカードを差し替えない(別の端末の変更を黙って取り込み、押す前の確かめが効かなかった)
  const load = useCallback(async (opts: { refreshCurrent?: boolean } = {}): Promise<boolean> => {
    const mySeq = ++loadSeq.current;
    const myMutation = mutationSeq.current;
    let res: Response;
    try {
      res = await fetchWithTimeout("/api/tasks?status=inbox");
    } catch {
      setOffline(true);
      return false;
    }
    setOffline(false);
    if (res.status === 401) {
      router.push("/login");
      return false;
    }
    if (!res.ok) return false;
    const body = await readJson(res);
    if (!body) return false;
    // 後から始めた読み込みがある・読み込みの間に手元で振り分けた時は、この応答を使わない
    if (mySeq !== loadSeq.current || myMutation !== mutationSeq.current) return true;
    const tasks = (body as unknown as { tasks: ApiTask[] }).tasks;
    // 入れた順(古い順)に裁く
    tasks.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const fresh = new Map(tasks.map((t) => [t.id, t]));
    const old = queueRef.current;
    const curId = currentIdRef.current;
    const cur = old?.find((t) => t.id === curId);
    if (old && cur && !opts.refreshCurrent) {
      const latest = fresh.get(cur.id);
      if (!latest) {
        // 見ているカードが別の所で Inbox から出た: 黙って替えず、題名を添えて知らせる
        const name = cur.title.length > 18 ? `${cur.title.slice(0, 18)}…` : cur.title;
        showToast({ text: `#${cur.seq}「${name}」は別の所で振り分けられたので外しました` });
      } else if (latest.title !== cur.title || (latest.acceptance ?? "") !== (cur.acceptance ?? "") || (latest.waitingFor ?? "") !== (cur.waitingFor ?? "")) {
        // 見ているカードの中身が変わった: カードは差し替えず、押す前の確かめで止めて見せ直す
        setChangedNote(`#${cur.seq} は別の所で内容が変わっています。振り分けを押すと新しい値を見せます`);
      }
    }
    // 読み直しは差分で取り込む。今の並び(取り消して戻したカード・後回し)は保ち、新しく Inbox に来た物だけ末尾に足す
    // (丸ごと差し替えると、取り消しで戻ったカードの位置と書きかけの欄が崩れた)
    setQueue((q) => {
      if (!q) return tasks;
      const kept = q
        .filter((t) => fresh.has(t.id))
        .map((t) => (t.id === curId && !opts.refreshCurrent ? t : fresh.get(t.id)!));
      const known = new Set(kept.map((t) => t.id));
      return [...kept, ...tasks.filter((t) => !known.has(t.id))];
    });
    // 「後で」にした物は読み直しでも先頭へ戻さない(戻すのは「後回しをもう一度見る」だけ)
    return true;
  }, [router]);

  useEffect(() => {
    load();
    // つながった時・画面に戻った時・別の所で台帳が変わった時(送った完了の取り消しなど)に読み直す
    // (遅い回線で一度オフライン表示になると、つながっても読み直さなかった)
    const reload = () => void load();
    const onVisible = () => {
      if (!document.hidden) reload();
    };
    window.addEventListener("online", reload);
    window.addEventListener(REFRESH_EVENT, reload);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("online", reload);
      window.removeEventListener(REFRESH_EVENT, reload);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);

  const current = queue?.find((t) => !skipped.has(t.id)) ?? null;
  currentIdRef.current = current?.id ?? null;
  queueRef.current = queue;
  // 送信待ちが残るカードは、押す前に振り分けられないと分かるようにする(押して初めてエラーが出ていた)
  const [, setQueueTick] = useState(0);
  useEffect(() => {
    const onQueue = () => setQueueTick((v) => v + 1);
    window.addEventListener(QUEUE_EVENT, onQueue);
    return () => window.removeEventListener(QUEUE_EVENT, onQueue);
  }, []);
  const queuedHere = current ? hasQueued(current.id) : false;
  const settled = useSettleGuard(current?.id ?? "");

  // 他者待ち・AIへ を押した時だけ、その判断に要る欄を出す(常に出すとカードの半分を占める)。
  // 長押しシートの他者待ちと同じく「選ぶ → 書く → もう一度押して移す」の流れにする
  const [asking, setAsking] = useState<"waiting" | "ai" | "date" | null>(null);
  // 押す前の読み直しで見つけた変更の知らせ(カードが替わるまで残す)
  const [changedNote, setChangedNote] = useState("");
  useEffect(() => setChangedNote(""), [current?.id]);
  // カードを出した時の値。書き直したかはこの値と比べる。読み直しで新しい値が来たら、書き直していない欄だけ入れ直す
  // (「今すぐ送る」で送った題名を、古い題名の欄が振り分けで上書きした)
  const shown = useRef<{ id: string; title: string; acceptance: string; waitingFor: string } | null>(null);
  useEffect(() => {
    const next = {
      id: current?.id ?? "",
      title: current?.title ?? "",
      acceptance: current?.acceptance ?? "",
      waitingFor: current?.waitingFor ?? "",
    };
    const prev = shown.current;
    shown.current = next;
    if (!prev || prev.id !== next.id) {
      setTitle(next.title);
      setAcceptance(next.acceptance);
      setWaitingFor(next.waitingFor);
      setAsking(null);
      setDateVal("");
      setDueVal("");
      setAiTarget("");
      return;
    }
    setTitle((v) => (v === prev.title ? next.title : v));
    setAcceptance((v) => (v === prev.acceptance ? next.acceptance : v));
    setWaitingFor((v) => (v === prev.waitingFor ? next.waitingFor : v));
  }, [current?.id, current?.title, current?.acceptance, current?.waitingFor]);

  const act = async (action: Action | "skip") => {
    if (!current || busy) return;
    // 「後で」は片付けないので止めない(続けて送れる)
    if (action === "skip") {
      setSkipped((prev) => new Set(prev).add(current.id));
      return;
    }
    // 次のカードが上がった直後の押下は捨てる。続けて押すと、読んでいない項目まで片付けていた(26回目)
    if (!settled()) return;
    const patch: Record<string, unknown> = {};
    // 題名に書いた記法(#タグ due:明日 p1 @事業 ac:… など)を読む。取り込みと同じ読み方(#215)
    const typed = title.trim();
    const q = typed ? parseQuickInput(typed, todayLocal(), clientAliases()) : null;
    const newTitle = q?.title.trim() || typed;
    if (newTitle && newTitle !== current.title) patch.title = newTitle;
    if (acceptance.trim() !== (current.acceptance ?? "")) patch.acceptance = acceptance.trim();
    if (q) {
      if (q.tags.length) patch.tags = [...new Set([...current.tags, ...q.tags])];
      if (q.dueDate) patch.dueDate = q.dueDate;
      if (q.scheduledDate) patch.scheduledDate = q.scheduledDate;
      if (q.priority !== undefined) patch.priority = q.priority;
      if (q.recur) patch.recur = q.recur;
      if (q.acceptance && !("acceptance" in patch)) patch.acceptance = q.acceptance;
      if (q.assigneeType === "ai") {
        patch.assigneeType = "ai";
        if (q.assigneeId) patch.assigneeId = q.assigneeId;
      }
    }
    const replace = (t: ApiTask) => setQueue((q) => (q ?? []).map((x) => (x.id === t.id ? t : x)));
    switch (action) {
      case "today":
        Object.assign(patch, { status: "todo", scheduledDate: todayLocal() });
        break;
      case "todo":
        // 日付なしのTodo = いつでも着手できる次の行動(ホームの「日付なし」に出る)
        patch.status = "todo";
        break;
      case "tomorrow":
        Object.assign(patch, { status: "todo", scheduledDate: addDays(todayLocal(), 1) });
        break;
      case "date":
        // 最初の1回は欄を出す。やる日を選んでから、もう一度「日付…」か Enter で移す
        if (asking !== "date" || !dateVal) {
          if (asking === "date") showToast({ text: "やる日を選んでください", tone: "error" });
          setAsking("date");
          return;
        }
        Object.assign(patch, { status: "todo", scheduledDate: dateVal });
        if (dueVal) patch.dueDate = dueVal;
        break;
      case "backlog":
        // 予定日が残ると浮上処理ですぐTodoへ戻ってしまう。寝かせる時は日付を外す(週次の「Backlogへ」と同じ)
        Object.assign(patch, { status: "backlog", scheduledDate: null });
        break;
      case "ai":
        // 受け入れ条件は任意。最初の1回は欄を出し、書くか、もう一度押せば移す
        if (asking !== "ai" && !acceptance.trim()) {
          setAsking("ai");
          return;
        }
        Object.assign(patch, { status: "todo", assigneeType: "ai" });
        // 名指し(選んだAI)。選ばなければ記法の @呼び名、無ければどのAIでも拾える共有に入る
        if (aiTarget) patch.assigneeId = aiTarget;
        break;
      case "waiting":
        if (!waitingFor.trim()) {
          if (asking !== "waiting") {
            setAsking("waiting");
            return;
          }
          showToast({ text: "待ちにするには「誰の何を待つか」を書いてください", tone: "error" });
          return;
        }
        // 他者待ちは「Todo + 待ち相手」で持つ(lib/place.ts)
        Object.assign(patch, { status: "todo", waitingFor: waitingFor.trim() });
        break;
      case "done":
        patch.status = "done";
        break;
      case "archive":
        patch.status = "archived";
        break;
    }
    // 締切より後の日に振り分けたら、締切も揃えて記録する。取り消しでは締切も戻す(#1021)
    const follows =
      typeof patch.scheduledDate === "string" && patch.dueDate === undefined && patch.status !== "backlog"
        ? dueFollowPatch(current, patch.scheduledDate)
        : {};
    Object.assign(patch, follows);
    setBusy(true);
    try {
      // 同じタスクの送信待ちが残っていれば先に送る(後の再送がこの振り分けを上書きしないように)
      if (hasQueued(current.id)) await flushQueue();
      // 送り切れなければ振り分けない(後から届いた古い更新が、この振り分けを上書きした)
      if (hasQueued(current.id)) {
        showToast({ text: `#${current.seq} は送信待ちの更新が残っています。つながってから振り分けてください`, tone: "error" });
        return;
      }
      // 押す前に読み直す。裏の再送で完了した物を「今日やる」が Todo に戻し、送った題名を古いカードが上書きした
      const check = await getJson(`/api/tasks/${current.id}`);
      if (check?.notFound) {
        showToast({ text: `#${current.seq} は削除されていたので外しました` });
        setQueue((q) => (q ?? []).filter((t) => t.id !== current.id));
        return;
      }
      if (!check?.task) {
        showToast({ text: `#${current.seq} を読み直せませんでした。電波の良い所でもう一度押してください`, tone: "error" });
        return;
      }
      const latest = check.task as ApiTask;
      if (latest.status !== "inbox") {
        showToast({ text: `#${current.seq} は${STATUS_LABELS[latest.status] ?? latest.status}になっていたので外しました` });
        setQueue((q) => (q ?? []).filter((t) => t.id !== current.id));
        return;
      }
      // 何が変わったかを出す(受け入れ条件だけが変わると、カードの見た目が同じまま知らせだけ出ていた)
      const changed: string[] = [];
      if (latest.title !== current.title) changed.push(`題名が「${latest.title.length > 20 ? `${latest.title.slice(0, 20)}…` : latest.title}」に`);
      if ((latest.acceptance ?? "") !== (current.acceptance ?? "")) changed.push("受け入れ条件が");
      if ((latest.waitingFor ?? "") !== (current.waitingFor ?? "")) changed.push("待ち相手が");
      if (changed.length > 0) {
        replace(latest);
        // 自分で書き直した題名は欄に残る。そのまま押すと、別の端末の題名を上書きすることも伝える
        // 何が変わったかは、押し直すまでカードの上に残す(4秒のトーストでは見直す前に消えた)。
        // 送信待ちが後から送った自分の編集のこともあるので「別の所で」と書く
        const mine = latest.title !== current.title && title.trim() !== current.title;
        setChangedNote(
          `#${current.seq} は別の所で${changed.join("・")}変わっていました。新しい値で見直してから押してください${
            mine ? "。欄の題名はあなたの書き直しのままです。そのまま押すと、書き直した題名で上書きします" : ""
          }${(latest.acceptance ?? "") !== (current.acceptance ?? "") ? `。新しい受け入れ条件: ${latest.acceptance || "(なし)"}` : ""}`
        );
        return;
      }
      const res = await fetchWithTimeout(`/api/tasks/${current.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => null))?.error ?? `HTTP ${res.status}`;
        showToast({ text: `#${current.seq} を振り分けられませんでした: ${err}`, tone: "error" });
        return;
      }
      // 取り消しで戻すカードは、書き直した内容を反映した物にする(サーバーには新しいタイトルが残る)
      const handled: ApiTask = {
        ...current,
        title: (patch.title as string | undefined) ?? current.title,
        acceptance: "acceptance" in patch ? (patch.acceptance as string) || null : current.acceptance,
      };
      setDone((v) => v + 1);
      mutationSeq.current += 1;
      setQueue((q) => (q ?? []).filter((t) => t.id !== handled.id));
      window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
      // どの振り分けも取り消せるようにする(押し間違えた Archive などが戻せなかった。#215)。
      // 完了と Archive は直前の置き場へ戻す。ほかは Inbox と、書き換えた欄の元の値へ戻す(書き直した題名は残す)
      // 日付で振り分けた時は、その日付を出す(「日付…に振り分けました」と読みにくかった)
      const sched = typeof patch.scheduledDate === "string" ? patch.scheduledDate.slice(5).replace("-", "/") : "";
      const label = action === "date" || action === "tomorrow" ? `${sched}の予定` : ACTIONS.find((a) => a.action === action)?.label ?? action;
      const name = handled.title.length > 18 ? `${handled.title.slice(0, 18)}…` : handled.title;
      const back: Record<string, unknown> =
        action === "done" || action === "archive"
          ? { revert: true, from: action === "done" ? "done" : "archived" }
          : Object.fromEntries([
              ["status", "inbox"],
              ...Object.keys(patch)
                .filter((k) => k !== "status" && k !== "title" && k !== "note" && k !== "noteKey")
                .map((k) => [k, (current as unknown as Record<string, unknown>)[k] ?? (k === "tags" ? [] : null)]),
              ...Object.entries(dueFollowBack(current, follows)),
            ]);
      showToast({
        id: "process-undo",
        text: action === "done" ? `「${name}」を完了にしました` : `「${name}」を${label}に振り分けました${follows.dueDate ? "(締切も変更)" : ""}`,
        action: {
          label: "取り消す",
          run: () => {
            // 押した結果を知らせる(押してもカードが今のカードの後ろに戻るだけで、戻ったか分からなかった)
            void patchTask(handled.id, back, { label: `#${handled.seq} の振り分けの取り消し` }).then((r) => {
              // 戻せなかったカードは振り分けたままなので、並びから外し直す
              if (!r.ok && !r.queued) {
                setQueue((q) => (q ?? []).filter((t) => t.id !== handled.id));
                setDone((v) => v + 1);
              }
              showToast({
                id: "process-undo",
                text: r.ok
                  ? `「${name}」を Inbox に戻しました。今のカードの次に出します`
                  : r.queued
                    ? `「${name}」の取り消しは送信待ちです。今のカードの次に出します`
                    : `「${name}」を戻せませんでした`,
                tone: r.ok || r.queued ? undefined : "error",
              });
            });
            setDone((v) => Math.max(0, v - 1));
            mutationSeq.current += 1;
            // 今のカードの後ろに戻す(先頭に戻すと、今のカードの書きかけの題名が入れ直しで消えた)
            setQueue((q) => {
              const list = (q ?? []).filter((t) => t.id !== handled.id);
              const at = list.findIndex((t) => t.id === currentIdRef.current);
              return at < 0 ? [handled, ...list] : [...list.slice(0, at + 1), handled, ...list.slice(at + 1)];
            });
          },
        },
      });
    } catch (err) {
      // 打ち切りは届いているかもしれない。読み直して、残っていれば押し直してもらう
      showToast({
        text:
          err instanceof DOMException && err.name === "AbortError"
            ? `#${current.seq} の応答がありません。届いている可能性があるので、読み直しました。残っていれば押し直してください`
            : "通信できず振り分けできませんでした",
        tone: "error",
      });
      void load();
    } finally {
      setBusy(false);
    }
  };

  /** 待ち・日付・AIへ の欄のキー: Enter で移す(受け入れ条件は複数行なので ⌘/Ctrl+Enter)、Esc で欄を閉じる(#215) */
  const fieldKey = (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>, action: "waiting" | "date" | "ai") => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape") {
      e.preventDefault();
      (e.target as HTMLElement).blur();
      setAsking(null);
      return;
    }
    const multiline = e.currentTarget.tagName === "TEXTAREA";
    if (e.key === "Enter" && (!multiline || e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void act(action);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // モーダルを開いている間は、裏の画面のキー操作を止める(一番上の層だけがキーを受ける)
      if (isModalOpen()) return;
      const el = document.activeElement;
      if (el && ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const key = shortcutKey(e);
      const hit = ACTIONS.find((a) => a.key === key);
      if (hit) {
        e.preventDefault();
        act(hit.action);
      } else if (key === "s") {
        e.preventDefault();
        act("skip");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, title, acceptance, waitingFor, busy, asking, dateVal, dueVal, aiTarget]);

  return (
    <>
      <div className="page-header">
        <h1 className="view-title">Inbox整理</h1>
        <div className="header-tools">
          {/* 送信中の印は件数の隣に出す(判断バーの直前に差し込むと、バーが押し下げられた。週次と同じ置き方) */}
          {slow && (
            <span className="weekly-sending" role="status">
              送信中…
            </span>
          )}
          {queue && current && (
            <span className="weekly-progress">
              残り {queue.filter((t) => !skipped.has(t.id)).length}
              {queue.some((t) => skipped.has(t.id)) && `(後回し ${queue.filter((t) => skipped.has(t.id)).length})`}
            </span>
          )}
          <AttentionBell />
        </div>
      </div>
      {queue === null ? (
        <div className="empty">{offline ? OFFLINE_LOADING : "読み込み中…"}</div>
      ) : !current ? (
        <div className="empty">
          {queue.length > 0
            ? `${done}件を振り分けました。${queue.length}件を後回しにしています`
            : done > 0
              ? `Inboxゼロ 🎉(${done}件を振り分けました)`
              : "Inboxは空です 🎉"}
          <div style={{ marginTop: 12, display: "flex", gap: 8, justifyContent: "center", flexWrap: "wrap" }}>
            {queue.length > 0 && (
              <button className="btn primary" onClick={() => setSkipped(new Set())}>
                後回しをもう一度見る
              </button>
            )}
            {returnTo && (
              <button className="btn primary" onClick={() => router.push(returnTo)}>
                週次レビューに戻る
              </button>
            )}
            <button className="btn" onClick={() => router.push("/")}>
              ホライズンへ
            </button>
          </div>
        </div>
      ) : (
        <div
          className="weekly-card process-card"
          onFocusCapture={(e) => {
            const el = e.target as HTMLElement;
            if (!el.matches("input, textarea")) return;
            setEditing(true);
            // バーが1段に縮みキーボードが出てから、入力欄の下端をバーより上へ出す
            setTimeout(() => revealAboveBar(el, ".process-actions"), 300);
          }}
          onBlurCapture={() => {
            // バーの形を戻すのは押した操作が終わってから(タップ中にボタンが動くと押し損じる)。
            // 別の入力欄へ移っただけなら縮めたままにする
            setTimeout(() => {
              const el = document.activeElement as HTMLElement | null;
              if (!el?.matches?.(".process-card input, .process-card textarea")) setEditing(false);
            }, 250);
          }}
        >
          <p className="process-hint">次の行動が分かる書き方に直してから振り分ける。2分で済むなら今やって「済んだ」</p>
          {changedNote && (
            <div className="review-notice" role="status">
              {changedNote}
            </div>
          )}
          <div className="process-title-row">
            <span className="task-id">#{current.seq}</span>
            {/* 長いタイトルは折り返して全文を見せる(1行の input では書き直す前の後半が見えない) */}
            <AutoTextarea
              className="process-title"
              value={title}
              onChange={(e) => setTitle(e.target.value.replace(/\n/g, " "))}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                  e.preventDefault();
                  (e.target as HTMLTextAreaElement).blur();
                }
              }}
              minHeight={36}
              enterKeyHint="done"
              aria-label="タイトル"
            />
          </div>
          {current.description && (
            <div className="weekly-desc">
              <CommentBody text={current.description} />
            </div>
          )}
          <div className="weekly-meta">
            {current.scheduledDate && <SchedChip date={current.scheduledDate} today={todayLocal()} long />}
            {current.dueDate && <DueChip date={current.dueDate} today={todayLocal()} long />}
            {current.tags.map((t) => (
              <span key={t} className="chip">
                #{t}
              </span>
            ))}
            <span className="weekly-age">
              追加: {stamp(current.createdAt)}・{actorInfo(current.createdBy).label}
            </span>
          </div>
          {asking && (
            <div className="process-fields">
              {asking === "waiting" ? (
                <label>
                  <span>誰(何)を待つ? 書いたら Enter か、もう一度「待ち」で移す(Esc でやめる)</span>
                  <input
                    autoFocus
                    value={waitingFor}
                    onChange={(e) => setWaitingFor(e.target.value)}
                    onKeyDown={(e) => fieldKey(e, "waiting")}
                    placeholder="例: 税理士から決算資料"
                  />
                </label>
              ) : asking === "date" ? (
                <div className="process-dates">
                  <label>
                    <span>やる日</span>
                    <input autoFocus type="date" value={dateVal} min={todayLocal()} onChange={(e) => setDateVal(e.target.value)} onKeyDown={(e) => fieldKey(e, "date")} />
                  </label>
                  <label>
                    <span>締切(任意)</span>
                    <input type="date" value={dueVal} onChange={(e) => setDueVal(e.target.value)} onKeyDown={(e) => fieldKey(e, "date")} />
                  </label>
                  {/* スマホの日付の選択には Enter が無く、もう一度「日付…」を押すとは気づきにくい(#355) */}
                  <button type="button" className="btn primary process-date-ok" disabled={busy || queuedHere || !dateVal} onClick={() => act("date")}>
                    {dateVal ? `${Number(dateVal.slice(5, 7))}/${Number(dateVal.slice(8, 10))} の予定で登録` : "予定で登録"}
                  </button>
                  <span className="process-field-hint">選んだら「予定で登録」か Enter で移す(Esc でやめる)</span>
                </div>
              ) : (
                <>
                  {aiSessions.length > 0 && (
                    <div className="process-ai-pick" role="group" aria-label="頼むAI">
                      <button type="button" className={`chip-btn${aiTarget === "" ? " on" : ""}`} aria-pressed={aiTarget === ""} onClick={() => setAiTarget("")}>
                        どのAIでも
                      </button>
                      {aiSessions.slice(0, 5).map((id) => (
                        <button key={id} type="button" className={`chip-btn${aiTarget === id ? " on" : ""}`} aria-pressed={aiTarget === id} onClick={() => setAiTarget(id)}>
                          {aiOptionLabel(id)}
                        </button>
                      ))}
                    </div>
                  )}
                  <label>
                    <span>受け入れ条件(任意)。書くか空のまま、⌘/Ctrl+Enter か、もう一度「AIへ」で移す(Esc でやめる)</span>
                    <textarea
                      autoFocus
                      value={acceptance}
                      onChange={(e) => setAcceptance(e.target.value)}
                      onKeyDown={(e) => fieldKey(e, "ai")}
                      rows={2}
                      placeholder="例: テストが通り、スマホ幅で表示が崩れないこと"
                    />
                  </label>
                </>
              )}
            </div>
          )}
          {queuedHere && (
            <div className="review-notice" role="status">
              このタスクには送信待ちの変更があります({queuedLabels(current.id)})。送れるまで振り分けられません。「後で」で次へ進めます{" "}
              {/* 週次と同じく、その場で送れるようにする */}
              <button
                className="btn"
                disabled={busy}
                onClick={async () => {
                  // 読み直しが終わるまで振り分けを止める(終わる前に押すと、送った自分の題名で「変わっていました」と出た)
                  setBusy(true);
                  // 送る物に完了が含まれていれば、送れた知らせ(取り消し付き)が列から出る。重ねて出さないために覚えておく
                  const sendsDone = queuedLabels(current.id).split("・").some((l) => l.endsWith("の完了"));
                  try {
                    await flushQueue();
                    if (hasQueued(current.id)) {
                      showToast({ text: "まだ送れません。電波の良い所でもう一度押してください", tone: "error" });
                      return;
                    }
                    // 送った結果、Inbox から出た(完了など)カードは、知らせてから外す(黙って次のカードに替わっていた)
                    const latest = await getJson(`/api/tasks/${current.id}`);
                    if (latest?.notFound || (latest?.task && latest.task.status !== "inbox")) {
                      // 知らせたカードは読み直しを待たずに外す(読み直しに失敗するとカードが残っていた)。題名も添える
                      const name = current.title.length > 18 ? `${current.title.slice(0, 18)}…` : current.title;
                      // 自分の完了を送っただけなら、列の「完了を送りました」に任せる(トーストが2枚重なっていた)
                      const status = latest?.task?.status as string | undefined;
                      if (!(status === "done" && sendsDone)) {
                        showToast({
                          text: latest?.notFound
                            ? `#${current.seq}「${name}」は削除されていたので外しました`
                            : `#${current.seq}「${name}」は${status === "done" ? "完了" : STATUS_LABELS[status!] ?? status}になったので外しました`,
                        });
                      }
                      setQueue((q) => (q ?? []).filter((t) => t.id !== current.id));
                    }
                    // 送れた知らせは列のトーストに任せる(2つ重なっていた)。読み直して欄を新しい値で入れ直す
                    // 読み直せなくても一覧は消さず、知らせてボタンを戻す
                    if (!(await load({ refreshCurrent: true }))) {
                      showToast({ text: "送れましたが、一覧を読み直せませんでした。電波の良い所で開き直してください", tone: "error" });
                    }
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                今すぐ送る
              </button>
            </div>
          )}
          <div className={`weekly-actions process-actions ${editing ? "compact" : ""}`}>
            {ACTIONS.map((a) => (
              <button
                key={a.action}
                className={`btn ${a.primary ? "primary" : ""} ${a.danger ? "danger" : ""} ${
                  a.whileEditing ? "" : "hide-while-editing"
                }`}
                disabled={busy || queuedHere}
                onClick={() => act(a.action)}
              >
                <span className="keycap">{a.key}</span> {a.label}
              </button>
            ))}
            <button className="btn ghost hide-while-editing" disabled={busy} onClick={() => act("skip")}>
              <span className="keycap">S</span> 後で
            </button>
          </div>
        </div>
      )}
    </>
  );
}

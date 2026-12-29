"use client";

import CommentBody from "./CommentBody";
import QuestionHint, { type QuestionHintData } from "./QuestionHint";
import { AiPickLine, AiPickMark } from "./AiPick";
import { PurposeLine } from "./DecisionPicks";
import { HumanOnlyLine, NextDayLine } from "./HumanOnly";
import { fetchWithTimeout, modalLayer, openTask, readJson, showToast } from "./taskActions";
import { askDraftReason } from "./DraftReason";
import type { ApiTask } from "./types";

import { useCallback, useEffect, useRef, useState } from "react";
import { REFRESH_EVENT } from "./QuickAdd";
import TaskModal from "./TaskModal";
import { OPEN_QUESTION_EVENT } from "./TurnInfo";
import { usePolling } from "./usePolling";
import type { EmbedProps } from "./bellTypes";
import { actorInfo, STATUS_LABELS } from "./types";
import { answerToSend, isWriteInOption, withWrittenText } from "@/lib/answerTarget";
import { useLayer } from "./useLayer";
import CloneDraft, { DRAFT_SEND, draftEditText, type CloneDraftData } from "./CloneDraft";
import AttachForm, { OptionConfirm } from "./AttachForm";
import { isOpen } from "./sendTry";
import { useAttach, useDropGuard } from "./useAttach";

interface Question {
  id: number;
  taskId: string;
  askedBy: string;
  text: string;
  options: string[];
  createdAt: string;
  taskSeq?: number | null;
  taskTitle?: string | null;
  /** AI が添えた型(#807) */
  hint?: QuestionHintData;
  /** AI の案(#1338)。勧める選択肢の文と、なぜ勧めるかの1行 */
  aiPick?: string | null;
  aiPickReason?: string | null;
  /** 本人だけ(#1336)。クローンと秘書長が答えない質問 */
  humanOnly?: boolean;
  /** 次の日にやる物を選ぶ質問か(#1834) */
  nextDay?: boolean;
  /** 何のためのタスクか(#1625)の1行 */
  purpose?: string;
  /** クローンの答えの下書き(#1261 の段2) */
  draft?: CloneDraftData;
}

/** ❓質問箱: AIからの判断要求に1キー/1クリックで回答する */
export default function QuestionBell({ embedded = false, visible = false, onClose, onRequestOpen, onCount }: EmbedProps = {}) {
  const [questions, setQuestions] = useState<Question[]>([]);
  // 一度でも読めたか(読む前の空と、質問が無い時の空を分ける)
  const [loaded, setLoaded] = useState(false);
  const [openState, setOpenState] = useState(false);
  const open = embedded ? visible : openState;
  // 開いている間は画面の上の層として積む(キーと Escape は一番上の層だけが受ける)
  const isTopLayer = useLayer(open && !embedded);
  const setOpen = (v: boolean | ((prev: boolean) => boolean)) => {
    const next = typeof v === "function" ? v(open) : v;
    if (!embedded) setOpenState(next);
    else if (next) onRequestOpen?.();
    else onClose?.();
  };
  const [idx, setIdx] = useState(0);
  const [freeText, setFreeText] = useState("");
  // クローンの下書き(#1261)の「直して送る」で書く欄に入れた時の、下書きの番号(送る時に添え、直したかを数える)
  const [cloneFrom, setCloneFrom] = useState<number | null>(null);
  /** 自由回答を入力中か。狭い画面では選択肢と一覧を畳み、キーボードの上に質問文と入力欄を残す */
  const [typing, setTyping] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  // 選択肢は「選択→もう一度で確定」の2段階(誤タップ=誤指示の防止。回答は取り消せない)
  const [selectedOpt, setSelectedOpt] = useState<number | null>(null);
  // 回答直後は確認表示を挟む。次の質問の選択肢が同じ位置に出て、連打で誤回答するのを防ぐ
  const [answered, setAnswered] = useState<{
    seq: number | null | undefined;
    status?: string;
    waitingFor?: string | null;
    /** 片付けで一緒に取り下がった他の質問の数 */
    others?: number;
  } | null>(null);
  // 通知(?q=質問ID)や行の「判断待ち」から開く対象。読み込み後に該当質問へ合わせる
  const pendingFocus = useRef<{ questionId?: number; taskId?: string } | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/questions");
      if (res.ok) {
        setQuestions((await res.json()).questions);
        setLoaded(true);
      }
    } catch {
      // ベストエフォート
    }
  }, []);

  useEffect(() => {
    load();
    window.addEventListener(REFRESH_EVENT, load);
    return () => window.removeEventListener(REFRESH_EVENT, load);
  }, [load]);

  usePolling(load);

  useEffect(() => {
    const q = Number(new URLSearchParams(window.location.search).get("q"));
    if (q) {
      pendingFocus.current = { questionId: q };
      // 再読込で開き直さないよう、URLからは消しておく
      const url = new URL(window.location.href);
      url.searchParams.delete("q");
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
    const onOpen = (e: Event) => {
      pendingFocus.current = { taskId: (e as CustomEvent<{ taskId?: string }>).detail?.taskId };
      load();
    };
    window.addEventListener(OPEN_QUESTION_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_QUESTION_EVENT, onOpen);
  }, [load]);

  useEffect(() => {
    const target = pendingFocus.current;
    if (!target || !loaded) return;
    // 一覧に無い質問(夜の間に預かっている物。#1748)は、タスクを開いて、そこで答えられるようにする
    if (target.taskId && !questions.some((q) => q.taskId === target.taskId)) {
      pendingFocus.current = null;
      openTask(target.taskId);
      return;
    }
    if (questions.length === 0) return;
    // 質問IDもタスクIDも無い呼び出し(週次レビューの「未回答の質問」)は先頭の質問を開く
    const i = questions.findIndex((q) =>
      target.questionId ? q.id === target.questionId : target.taskId ? q.taskId === target.taskId : true
    );
    pendingFocus.current = null;
    if (i >= 0) {
      setIdx(i);
      setAnswered(null);
      setOpen(true);
    }
  }, [questions, loaded]);

  useEffect(() => {
    // 埋め込み時は親(AttentionBell)が外側クリックとEscapeを受け持つ
    if (!open || embedded) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isTopLayer()) setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const current = questions[Math.min(idx, Math.max(questions.length - 1, 0))];
  // 答えに添える写真とファイル(#1811)。留めは、タスクの窓・AI の画面と同じ鍵にし、添えた物は質問ごとに分けて持つ
  const attach = useAttach(current?.taskId ?? "", {
    button: "送る",
    lost: `#${current?.taskSeq} の質問の答えを送れませんでした。もう一度添えて送ってください`,
    lostUnsure: `#${current?.taskSeq} の質問の答えが届いたか分かりません。タスクを開いて、出ているかを確かめてください`,
    slot: String(current?.id ?? ""),
  });
  // 欄を外して落とすと、ブラウザがそのファイルを開き、画面が消える。箱を開いている間だけ防ぐ
  useDropGuard(open);
  const openNow = useRef(open);
  openNow.current = open;
  /** 添えた物を送っている質問。その間に一覧から消えても、「別の所で回答」とは言わない */
  const sendingFiles = useRef<number | null>(null);
  const [sendingSeq, setSendingSeq] = useState<number | null>(null);

  /** 答えが届いた後の片付けと、✓ のカード */
  const arrived = (q: Question, data: { task?: ApiTask; withdrawnOthers?: number; differedDraft?: number } | null) => {
    drafts.current.delete(q.id);
    // 送っている間に別の質問へ移っていたら、そちらの書きかけは消さない
    if (shownId.current === q.id || shownId.current === null) {
      setFreeText("");
      setCloneFrom(null);
      // 選んだ状態を次の質問へ持ち越さない
      setSelectedOpt(null);
    }
    if (data) {
      const task = data.task;
      setAnswered({ seq: q.taskSeq, status: task?.status, waitingFor: task?.waitingFor, others: data.withdrawnOthers });
      // 秘書の案と違う答えなら、一言の訳を書ける欄を出す(#1439)
      askDraftReason(data, q.taskSeq);
    } else {
      showArrived(q.taskSeq, q.taskId);
    }
    window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
  };
  /** 応答が返らなかった答え。後で一覧から消えたら、自分の答えが届いていた */
  const markUnsure = (q: Question) => {
    timedOut.current.add(q.id);
    timedOutSeq.current.set(q.id, { seq: q.taskSeq, taskId: q.taskId });
  };
  /** 文と添えた物を、1回で送る(#1811)。送れなかった訳は、欄の中に出る */
  const answerWithFiles = async (q: Question, text: string, fromDraft: number | null, button?: string) => {
    setBusy(true);
    setNotice("");
    sendingFiles.current = q.id;
    setSendingSeq(q.taskSeq ?? null);
    const what = attach.any ? `(${attach.words()}を添えた)` : "";
    try {
      const ok = await attach.send(`/api/questions/${q.id}/answer`, { answer: text, ...(fromDraft ? { fromDraft: String(fromDraft) } : {}) }, (data) => {
        attach.clear();
        arrived(q, data as { task?: ApiTask; withdrawnOthers?: number; differedDraft?: number });
        // 送っている間に箱を閉じていたら、✓ のカードが見えない
        if (!openNow.current) showToast({ text: `#${q.taskSeq} の質問に答えました${what}` });
      }, button);
      if (!ok) {
        if (isOpen(q.taskId)) markUnsure(q);
        // 送れなかった訳は、その質問の欄に出る。箱を閉じている時と、別の質問を見ている時は、下の知らせに出す
        if (!openNow.current || shownId.current !== q.id) showToast({ text: `#${q.taskSeq} の質問の答えを送れませんでした。質問箱かタスクを開いて、確かめてください`, tone: "error" });
      }
    } finally {
      sendingFiles.current = null;
      setSendingSeq(null);
      setBusy(false);
      load();
    }
  };

  // 添えた物の支度が終わっていないか、送っている間。黙って何もしないと、答えたと思って箱を閉じる
  const wait = busy || attach.locked || attach.blocked;
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!wait) setHeld(false);
  }, [wait]);
  const answer = async (q: Question, text: string, fromDraft: number | null = null, button?: string) => {
    if (wait && !busy) setHeld(true);
    if (wait || (!text.trim() && !attach.any)) return;
    if (attach.any || attach.unsure) return answerWithFiles(q, text, fromDraft, button);
    setBusy(true);
    setNotice("");
    try {
      const res = await fetchWithTimeout(`/api/questions/${q.id}/answer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answer: text, ...(fromDraft ? { fromDraft } : {}) }),
      });
      if (res.ok) {
        // 本文も8秒で打ち切る(本文が止まると busy が戻らず、質問箱が固まった)。読めなければ台帳から読み直して ✓ を出す
        arrived(q, (await readJson(res)) as { task?: ApiTask; withdrawnOthers?: number; differedDraft?: number } | null);
      } else {
        // 二重回答・競合を握りつぶさない
        const err = (await readJson(res))?.error ?? "回答に失敗しました";
        if (err.includes("回答済み") && timedOut.current.has(q.id)) {
          // 打ち切りの後の押し直し: 自分の回答が届いていた
          drafts.current.delete(q.id);
          setFreeText("");
          setNotice("先ほどの回答が届いていました");
          showArrived(q.taskSeq, q.taskId);
          window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
        } else {
          setNotice(err.includes("回答済み") ? "この質問は別の場所で回答済みでした。一覧を更新します" : err);
        }
        load();
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") {
        markUnsure(q);
        // 選んだ選択肢を残す(選び直さないと押し直せず、2回押す必要があった)。書いて答える選択肢は、1行目で見分ける(#707)
        const oi = q.options.findIndex((o) => text === o || text.startsWith(`${o}\n`));
        if (oi >= 0) setSelectedOpt(oi);
        setNotice("応答がありません。届いているかもしれません。もう一度押すと確かめます");
      } else {
        setNotice("通信できず送信できませんでした。入力は残してあります。もう一度押してください");
      }
    } finally {
      setBusy(false);
    }
  };

  // 書いて答える選択肢を選んでいる時(#707)。下の欄に書いた文を、2行目から添えて送る
  const writeIn = current && selectedOpt !== null && isWriteInOption(current.options[selectedOpt] ?? "") ? current.options[selectedOpt] : null;

  const bySend = answerToSend(selectedOpt === null ? null : current?.options[selectedOpt] ?? null, freeText);

  // 表示中の質問は id で追う。再取得で前の質問が消えて並びがずれても、同じ質問を出し続ける
  const shownId = useRef<number | null>(null);
  useEffect(() => {
    if (shownId.current === null) return;
    const i = questions.findIndex((q) => q.id === shownId.current);
    if (i >= 0 && i !== idx) setIdx(i);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [questions]);

  // 書きかけの自由回答は質問ごとに持つ。◀▶ や一覧で切り替えても消さず、戻れば続きから書ける。
  // 書きかけの質問が別の所で回答されて一覧から消えた時だけ、送っていないことを知らせる
  // 応答が返らなかった回答(押し直しで「回答済み」と言われたら、自分の回答が届いていた)
  const timedOut = useRef<Set<number>>(new Set());
  const timedOutSeq = useRef(new Map<number, { seq: number | null | undefined; taskId: string }>());
  // 届いていた回答の ✓ カードにも、タスクの戻り先を添える(読み直して確かめる)
  const showArrived = (seq: number | null | undefined, taskId?: string) => {
    setAnswered({ seq });
    if (!taskId) return;
    void fetchWithTimeout(`/api/tasks/${taskId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.task) setAnswered((cur) => (cur && cur.seq === seq ? { seq, status: d.task.status, waitingFor: d.task.waitingFor } : cur));
      })
      .catch(() => {});
  };
  const drafts = useRef(new Map<number, string>());
  useEffect(() => {
    setSelectedOpt(null);
    setCloneFrom(null);
    const prev = shownId.current;
    if (prev !== null && prev !== current?.id) {
      if (freeText.trim()) drafts.current.set(prev, freeText);
      if (!questions.some((q) => q.id === prev)) {
        const added = hadFiles.current;
        attach.clear(String(prev));
        if (sendingFiles.current === prev) {
          // 添えた物を送っている間に消えた。届いたかは、送り終えた所(answerWithFiles)が知らせる
        } else if (timedOut.current.has(prev)) {
          // 応答が返らなかった回答が、実は届いていた(再取得で一覧から消えた)
          timedOut.current.delete(prev);
          drafts.current.delete(prev);
          setNotice("先ほどの回答が届いていました");
          // 押し直しで分かった時と同じく、どの質問に答えたかを ✓ のカードで出す
          const info = timedOutSeq.current.get(prev);
          showArrived(info?.seq, info?.taskId);
        } else if (freeText.trim() || added) {
          drafts.current.delete(prev);
          setNotice("書きかけの回答を送る前に、その質問は別の所で回答されました。書きかけは送っていません");
        }
      }
    }
    shownId.current = current?.id ?? null;
    setFreeText(current ? drafts.current.get(current.id) ?? "" : "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.id]);
  // 上の所が読む、替わる前の質問に添えた物があったか。上より後に書き換える
  const hadFiles = useRef(false);
  useEffect(() => {
    hadFiles.current = attach.any;
  });

  // 書いて答える選択肢(#707)は、押したら下の欄へ移る。欄に書いた文を、2行目から添えて送る
  const freeRef = useRef<HTMLInputElement>(null);
  const optionAnswer = (q: Question, i: number) => (isWriteInOption(q.options[i]) ? withWrittenText(q.options[i], freeText) : q.options[i]);
  const pickOption = (q: Question, i: number) => {
    if (selectedOpt === i) {
      // 選んだ物は、届くまで残す(arrived が外す)。先に外すと、送れなかった時の「送る」が、選択肢を落として添えた物だけを送った
      void answer(q, optionAnswer(q, i));
    } else {
      setSelectedOpt(i);
      if (isWriteInOption(q.options[i])) freeRef.current?.focus();
    }
  };

  // 選択肢の1-9キーは「入力欄の外」でだけ効かせる(自由入力の1文字目と衝突させない)。
  // 同じ数字をもう一度(またはEnter)で確定
  useEffect(() => {
    if (!open || !current) return;
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement;
      if (el && ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)) return;
      // 箱の中のほかのボタン(添えた物の × や ▶)を選んでいる時の Enter は、そのボタンの物。答えを送ると、取り消せない
      if (e.key === "Enter" && el?.closest(".question-panel button:not(.question-option)")) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // 上にモーダルなどの層が重なっている間は答えない(裏のベルに判断が送られた)
      if (embedded ? modalLayer.count() > 0 : !isTopLayer()) return;
      // 「回答しました」の表示中は受けない(画面に出ていない次の質問に答えていた。回答は取り消せない)
      if (answered) return;
      const n = Number(e.key);
      if (n >= 1 && n <= current.options.length) {
        e.preventDefault();
        pickOption(current, n - 1);
      } else if (e.key === "Enter" && selectedOpt !== null) {
        e.preventDefault();
        void answer(current, optionAnswer(current, selectedOpt));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    // freeText: 書いて答える選択肢を Enter で送る時に、書いた今の文を使う(#707)。attach の物: 添えた今の物を送る(#1811)
  }, [open, current?.id, busy, selectedOpt, answered, freeText, attach.any, attach.unsure, attach.blocked, attach.locked, attach.picks.items, attach.files.items]);


  useEffect(() => {
    onCount?.(questions.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [questions.length]);
  return (
    <div className="bell-wrap" ref={ref}>
      {!embedded && (
      <button
          className="bell-btn"
          title="AIからの質問(回答するとタスクが自動でTodoに戻る)"
          onClick={() => {
            setAnswered(null);
            setOpen((v) => !v);
          }}
        >
          <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M5.5 6a2.5 2.5 0 1 1 3.4 2.33c-.55.21-.9.72-.9 1.31V10" />
            <circle cx="8" cy="12.6" r="0.4" fill="currentColor" />
            <rect x="1.8" y="1.8" width="12.4" height="12.4" rx="3.4" />
          </svg>
          {questions.length > 0 && (
            <span className="bell-badge question">{questions.length > 9 ? "9+" : questions.length}</span>
          )}
        </button>
      )}
      {open && (
        <div className={`bell-panel question-panel ${embedded ? "embedded" : ""}`}>
          <div className="bell-panel-head">
            <span>質問箱({questions.length})</span>
          </div>
          {answered ? (
            <div className="question-answered" role="status">
              <p>
                ✓ #{answered.seq} に回答しました。{whereAfterAnswer(answered.status, answered.waitingFor)}
                {answered.others ? `。他の質問 ${answered.others}件も取り下げました` : ""}
              </p>
              {questions.length > 0 ? (
                <button className="btn primary" onClick={() => setAnswered(null)}>
                  次の質問へ({questions.length}件)
                </button>
              ) : (
                <button className="btn" onClick={() => setOpen(false)}>
                  閉じる
                </button>
              )}
            </div>
          ) : !current ? (
            <div className="empty">未回答の質問はありません</div>
          ) : (
            <div className={`question-body ${typing ? "typing" : ""}`}>
              <PurposeLine text={current.purpose} />
              <button
                className="question-task"
                onClick={() => {
                  setViewing(current.taskId);
                  setOpen(false);
                }}
              >
                <span className="task-id">#{current.taskSeq}</span> {current.taskTitle}
              </button>
              <div className="question-meta">
                <span className={`actor-badge ${actorInfo(current.askedBy).kind}`} title={current.askedBy}>
                  {actorInfo(current.askedBy).label}
                </span>
                からの質問
              </div>
              <div className="question-text">
                <CommentBody text={current.text} />
              </div>
              <QuestionHint hint={current.hint} />
              <HumanOnlyLine on={current.humanOnly} />
              <NextDayLine on={current.nextDay} />
              <AiPickLine pick={current.aiPick} reason={current.aiPickReason} />
              {current.draft && (
                <CloneDraft
                  draft={current.draft}
                  busy={wait}
                  onSend={() => void answer(current, current.draft!.answer ?? "", current.draft!.id, DRAFT_SEND)}
                  onEdit={() => {
                    setFreeText(draftEditText(current.draft!) ?? "");
                    setCloneFrom(current.draft!.id);
                    setSelectedOpt(null);
                    freeRef.current?.focus();
                  }}
                />
              )}
              {current.options.length > 0 && (
                <div className="question-options">
                  {current.options.map((opt, i) => (
                    <button
                      key={i}
                      className={`question-option ${selectedOpt === i ? "selected" : ""} ${selectedOpt === i && isWriteInOption(opt) ? "writein-picked" : ""}`}
                      disabled={wait}
                      onClick={() => pickOption(current, i)}
                    >
                      <span className="keycap">{i + 1}</span> {opt}
                      <AiPickMark on={!!current.aiPickReason && current.aiPick === opt} />
                      {selectedOpt === i && <OptionConfirm write={isWriteInOption(opt)} attach={attach} />}
                    </button>
                  ))}
                </div>
              )}
              <AttachForm
                attach={attach}
                what="質問の答え"
                after="終わると、タスクのコメントに出ます"
                inputRef={freeRef}
                value={freeText}
                onChange={setFreeText}
                onSubmit={() => void answer(current, bySend.answer, bySend.byOption ? null : cloneFrom)}
                ready={selectedOpt !== null}
                busy={busy}
                placeholder={writeIn ? `「${writeIn}」の中身を書く…` : current.options.length ? "または自由に回答…" : "回答を入力…"}
                onFocus={() => setTyping(true)}
                onBlur={() => setTimeout(() => setTyping(false), 200)}
              />
              {sendingSeq !== null && sendingSeq !== current.taskSeq && (
                <p className="file-note" role="status">
                  #{sendingSeq} の答えを送っています(写真やファイルを添えた物)。終わると、この質問にも答えられます
                </p>
              )}
              {held && !busy && wait && (
                <div className="question-notice" role="alert">
                  まだ送っていません。{attach.locked ? "前に押した分を送っています。終わってから、もう一度押してください" : "添えた物の所の知らせを見て、済んだら、もう一度押してください"}
                </div>
              )}
              {notice && <div className="question-notice">{notice}</div>}
              {questions.length > 1 && (
                <>
                  <div className="question-rest">
                    <button
                      className="ghost-btn"
                      onClick={() => setIdx((v) => (v - 1 + questions.length) % questions.length)}
                    >
                      ◀
                    </button>
                    {Math.min(idx, questions.length - 1) + 1} / {questions.length} 件
                    <button
                      className="ghost-btn"
                      onClick={() => setIdx((v) => (v + 1) % questions.length)}
                    >
                      ▶
                    </button>
                  </div>
                  <div className="question-list">
                    {questions.map((q, i) => (
                      <button
                        key={q.id}
                        className={`question-list-item ${
                          i === Math.min(idx, questions.length - 1) ? "active" : ""
                        }`}
                        onClick={() => setIdx(i)}
                      >
                        <span className="task-id">#{q.taskSeq}</span>{" "}
                        {q.text.length > 42 ? `${q.text.slice(0, 42)}…` : q.text}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}
      {viewing && <TaskModal id={viewing} onClose={() => setViewing(null)} />}
    </div>
  );
}

/** 回答の後にタスクがどこへ戻ったか(質問前の置き場へ戻る。他の質問が残れば判断待ちのまま) */
function whereAfterAnswer(status: string | undefined, waitingFor: string | null | undefined): string {
  if (!status) return "";
  if (status === "waiting") return "他の質問が残っているため、判断待ちのままです";
  if (status === "archived") return "タスクを Archive しました(Archived の一覧で見られます)";
  // 他者待ちは「Todo + 待ち相手」で持つ(lib/place.ts)
  if (status === "waiting_ext" || (status === "todo" && waitingFor && !waitingFor.startsWith("質問:"))) {
    return `タスクは待ち${waitingFor ? `(${waitingFor})` : ""}へ戻りました`;
  }
  return `タスクは${STATUS_LABELS[status] ?? status}へ戻りました`;
}

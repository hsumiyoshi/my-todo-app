"use client";

import GoalsCard from "./TodayThree";
import { toggleChat, useChatOpen } from "./ChatDock";
import { ChiefAskCount } from "./ChiefAskCount";
import ChatPanel from "./ChatPanel";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import AttentionBell from "./AttentionBell";
import AutoTextarea from "./AutoTextarea";
import { JobRunsChip, JobRunsPanel, useJobRuns } from "./JobRuns";
import CommentBody from "./CommentBody";
import { AI_ACTIVE_KEY } from "./MobileQuickAdd";
import { REFRESH_EVENT } from "./QuickAdd";
import { backAtLabel } from "@/lib/asideRule";
import NightBand from "./NightBand";
import { EveningGate } from "./EveningCard";
import { useEvening } from "./useEvening";
import { eveningPhase } from "@/lib/evening/rules";
import ReportTidy from "./ReportTidy";
import type { TidyView } from "@/lib/topicRules";
import { AI_EFFORTS, AI_MODEL_LABELS, AI_MODELS, aiRunLabel } from "@/lib/aiRun";
import { usePolling } from "./usePolling";
import PrepForm from "./PrepForm";
import WaitForm from "./WaitForm";
import { fetchWithTimeout, jaError, openTask, showToast } from "./taskActions";
import { askDraftReason } from "./DraftReason";
import { useSettleGuard } from "./useSettleGuard";
import TodaySign from "./TodaySign";
import VoiceMark, { VoiceSign } from "./VoiceMark";
import { useTodayKey } from "./todayData";
import { actorInfo, type ApiTask, TALK_MARK, VOICE_MARK } from "./types";
import { PHONE_MQ } from "./phone";
import { fmtShort } from "./dates";
import { compactMessages } from "./feedMessages";
import { AttachButtons, AttachList } from "./AttachBox";
import { hideAttachmentHint } from "@/lib/attachmentNoteText";
import { newClientId } from "./sendTry";
import { sendingLabel, useAttach, useDropGuard, type Attach } from "./useAttach";
import { isWriteInOption, withWrittenText } from "@/lib/answerTarget";
import CloneDraft, { draftEditText, type CloneDraftData } from "./CloneDraft";
import { AiPickLine, AiPickMark } from "./AiPick";
import DecisionPicks, { DecidedLine, PurposeLine, type DecisionSend } from "./DecisionPicks";
import { type Decision } from "@/lib/reportDecisions";
import type { Pen } from "@/lib/pen";
import { HumanOnlyLine, NextDayLine } from "./HumanOnly";
import { useSecretaryName } from "./secretaryName";

/** サーバーの FeedMessage / FeedThread / FeedColumn と同じ形(lib/aiFeed.ts) */
interface FeedMessage {
  key: string;
  actor: string;
  /** 文を書いた印(lib/pen.ts) */
  penned?: Pen;
  kind: "request" | "comment" | "report" | "question" | "reject";
  text: string;
  at: string;
  /** answeredBy は答えた人。"clone" はクローン(#1261 の段3)の答え */
  question?: {
    id: number;
    options: string[];
    answer: string | null;
    answeredBy?: string | null;
    /** AI の案(#1338)。勧める選択肢の文と、なぜ勧めるかの1行 */
    aiPick?: string | null;
    aiPickReason?: string | null;
    /** 本人だけ(#1336)。クローンと秘書長が答えない質問 */
    humanOnly?: boolean;
    /** 次の日にやる物を選ぶ質問か(#1834) */
    nextDay?: boolean;
  };
  /** 報告に付いた「決める事」と選択肢(#1625) */
  decisions?: Decision[];
  /** 報告に書いた「最後に決まった事」(#1744) */
  decided?: string;
}
type Phase = "ask" | "review" | "replied" | "released" | "waiting" | "ai" | "later" | "done" | "yours" | "aside";
/** 「あとで」にしまえる番(#998。lib/aiFeed.ts の ASIDE_FROM と同じ)。ほかの欄は、元からたたんである */
const ASIDE_FROM: readonly Phase[] = ["ask", "review", "replied", "released", "ai"];
interface FeedThread {
  task: ApiTask;
  messages: FeedMessage[];
  earlier: number;
  lastAt: string;
  lastAiAt: string | null;
  /** 選ぶ前の報告に付いた、題名の案と、合流した元のタスク(#1743) */
  tidy?: TidyView | null;
  /** AIの最後の発言が届いた時刻。夜に預かった物は朝7時(#1748) */
  newAt?: string | null;
  lastHumanAt: string | null;
  openQuestionId: number | null;
  /** 何のためのタスクか(#1625)の1行 */
  purpose?: string | null;
  needsReview: boolean;
  phase: Phase;
  canReply: boolean;
  started: boolean;
  working: boolean;
  /** やりとりの数(省いた古い物も含む)と、続けて依頼した数・質問の数(#338) */
  counts?: { total: number; rejects: number; questions: number };
  /** 手続きを待っている物(#460)。待っている前提の番号と、元の番(質問・報告・名指し外れ) */
  waitingOn?: number[];
  heldPhase?: Phase;
  /** 「声で話す」の印(#1852) */
  voice?: boolean;
  /** 「あとで」にしまった物(#998)が、次の朝に戻る時刻 */
  asideUntil?: string;
  /** クローンの答えの下書き(#1261 の段2)。未回答の質問か、選ぶ前の報告に付く */
  draft?: CloneDraftData;
}
interface FeedColumn {
  id: string;
  label: string;
  project: string | null;
  lastActiveAt: string | null;
  /** 人間のコメントに、まだ返していない物(#814 の D)。since はいちばん古い物を書いた時刻 */
  waiting?: { count: number; since: string } | null;
  threads: FeedThread[];
  more: number;
}

/**
 * 前の「頼み方」のボタンで付けたタグ。やりとりの見出しに札として出す。
 * ボタンは #268 で外した。相談か作業かは、AIが依頼の中身から読む
 */
const KIND_TAGS = ["相談", "調査", "レビュー"];

/** 人間の番。質問 → 報告 → 名指し外れ の順に上へ置く */
const MINE_ORDER: Partial<Record<Phase, number>> = { ask: 0, review: 1, released: 2 };
const isMine = (t: FeedThread) => t.phase in MINE_ORDER;

const SEEN_KEY = "todo:ai-seen";
const TAB_KEY = "todo:ai-tab";
/** スマホのタブの「受付」(#1156)。AI の列の id と重ならない名前 */
const CHAT_TAB = "#chat";
const DRAFT_PREFIX = "todo:ai-draft:";
const AUTO_REVIEWER = "policy:auto";

function readJson(key: string): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, string>;
  } catch {
    return {};
  }
}
function writeSeen(ids: string[], at: string) {
  try {
    const cur = readJson(SEEN_KEY);
    for (const id of ids) cur[id] = at;
    localStorage.setItem(SEEN_KEY, JSON.stringify(cur));
  } catch {
    // 覚えられない端末では、未読の印が毎回出る
  }
}

/** 書きかけを端末に残す(読み直しや区分の移動で部品が作り直されても消えない)。3つ目は、端末に残した文の読み直し */
function useDraft(key: string): [string, (v: string) => void, () => void] {
  const full = DRAFT_PREFIX + key;
  const read = () => {
    try {
      return sessionStorage.getItem(full) ?? "";
    } catch {
      return "";
    }
  };
  const [value, setValue] = useState(read);
  const set = useCallback(
    (v: string) => {
      setValue(v);
      try {
        if (v) sessionStorage.setItem(full, v);
        else sessionStorage.removeItem(full);
      } catch {
        // 残せなくても書ける
      }
    },
    [full]
  );
  return [value, set, () => setValue(read())];
}

const pad = (n: number) => String(n).padStart(2, "0");
/** 今日なら時刻だけ、ほかは月/日 と時刻 */
function when(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const hm = `${d.getHours()}:${pad(d.getMinutes())}`;
  return d.toDateString() === now.toDateString() ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

/** 1行目を題名、残りを説明にする。1行目が長すぎる時は、全文を説明に残す */
function splitAsk(text: string): { title: string; description: string | null } {
  const [first, ...rest] = text.trim().split("\n");
  const head = first.trim();
  if (head.length > 80) return { title: `${head.slice(0, 80)}…`, description: text.trim() };
  const body = rest.join("\n").trim();
  return { title: head, description: body || null };
}

/** 通信の失敗を日本語にする(英語の「Failed to fetch」をそのまま見せていた) */
function netError(e: unknown): string {
  if (e instanceof DOMException && e.name === "AbortError") return "応答がありません。届いたかもしれないので、読み直した一覧で確かめてください";
  if (e instanceof TypeError) return "通信できませんでした。電波の良い所でもう一度押してください";
  return jaError((e as Error).message);
}

/** 「あとで」から戻る時刻(#998)。タスクの窓でも使う(#1138。lib/asideRule.ts) */
const backAt = (iso?: string) => backAtLabel(iso);

/** 誰の番かを1つの言葉で出す(英語の状態名と印を並べていた) */
/** 状況の一覧の1行に出す、短い状況(#345)。長い文は、やりとりの枠の turnLabel で読む */
function shortTurn(t: FeedThread): string {
  switch (t.phase) {
    case "ask":
      return "質問";
    case "review":
      return "報告待ち";
    case "replied":
      return "AIの返事待ち";
    case "released":
      return "名指しなし";
    case "waiting":
      return "待っている";
    case "aside":
      return "あとで";
    case "ai":
      return t.working ? "作業中" : t.started ? "受け取り済み" : "受け取り待ち";
    case "yours":
      return "自分で続ける";
    case "later":
      return t.task.scheduledDate ? `予定 ${fmtShort(t.task.scheduledDate)}` : "予定日待ち";
    default:
      if (t.messages[t.messages.length - 1]?.kind === "reject") return "続けて依頼";
      return "完了";
  }
}

function turnLabel(t: FeedThread): string {
  switch (t.phase) {
    case "ask":
      return "質問に答えてください";
    case "review":
      // 選ぶまで作業中のまま(#459)。前提の解除と日課の次の回は「完了にする」の時
      return "報告が届きました。完了にするか選んでください(選ぶまで作業中)";
    case "replied":
      // 報告に返した後(#714)。AIが返すまでは AIの番。選ぶのは今でもできる
      return "あなたの返事をAIに届けました。AIの返事待ち(報告は、選ぶまで作業中)";
    case "released":
      return "名指しが外れ、誰も拾っていません";
    case "waiting":
      return `${(t.waitingOn ?? []).map((n) => `#${n}`).join("・")} を待っています(終わると、あなたの番に戻る)`;
    case "aside":
      return `あとでにしまっています(${backAt(t.asideUntil)}に戻る。AIが書くと、すぐ戻る)`;
    case "ai":
      // 「作業中」は占有している時だけ。占有が無く、AIが返した物は受け取り済み(#275)
      return t.working ? "AIが作業中" : t.started ? "AIが受け取り済み" : "AIの受け取り待ち";
    case "yours":
      // 「自分で続ける」で引き取った物など。人間担当へのコメントはAIに届かない(#306)
      return "自分で続けています(AIは動きません)";
    case "later":
      // 予定日が先の物は、AIもその日まで動かない(#274)
      return t.task.scheduledDate ? `予定日 ${fmtShort(t.task.scheduledDate)} まで待つ` : "予定日まで待つ";
    default:
      // 日課の「続けて依頼する」は次の回へ引き継ぎ、この回は判断済みで閉じる。完了と書かない(26回目)
      if (t.messages[t.messages.length - 1]?.kind === "reject") return "続けて依頼した(次の回で受ける)";
      return t.task.reviewedBy === AUTO_REVIEWER ? "完了(自動承認)" : "完了";
  }
}

/**
 * AI画面(#196): 事業・プライベート・開発のAIに頼み、返事を読む。
 * Desktop で3人のAIを並べて使っていた形を、PCは3列・スマホはタブで再現する。
 * 返信・質問への回答・報告への判断(完了にする・続けて依頼する・取り下げる)は、その場でできる(詳細を開かなくてよい)。
 * 各列は「あなたの番」「AIの番」「完了」に分け、手を動かす物を上に置く(#208 のレビュー)
 */
export default function AiView() {
  const router = useRouter();
  useDropGuard();
  const [columns, setColumns] = useState<FeedColumn[] | null>(null);
  const [failed, setFailed] = useState(false);
  // AI が変えた物(#1227)のうち、まだ見ていない数。上の「AI が変えた物(N)」に出す
  const [changesUnseen, setChangesUnseen] = useState<number | null>(null);
  // 秘書(#1261 のクローン。#1371 で秘書にまとめた)の、まだ見ていない案の数。上の「秘書(N)」に出す(0の時は数を出さない)
  const [clonePending, setClonePending] = useState(0);
  // 秘書の呼び名(#1371)
  const secretary = useSecretaryName();
  const [tab, setTab] = useState<string | null>(null);
  const [phone, setPhone] = useState(false);
  // PC の受付の窓(#1156)。どの画面からも開く窓(#1170。components/ChatDock.tsx)と同じ物を開け閉めする
  const chatOn = useChatOpen();
  // 列ごとに、その列を初めて見た時点の「前に読んだ時刻」。見ている間は未読の印を消さない
  const [seenAtOpen, setSeenAtOpen] = useState<Record<string, string>>({});
  // いま端末に覚えている「読んだ時刻」(見ていないタブの印に使う)
  const [seenNow, setSeenNow] = useState<Record<string, string>>({});
  // 通知から開いた時の対象(/ai?task=<id>)
  const [focusTask, setFocusTask] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  // 初めて開くAIは、直近1日の発言だけを未読にする(前からのやりとりがすべて未読に並んだ)
  const dayAgo = useMemo(() => new Date(Date.now() - 86_400_000).toISOString(), []);

  useEffect(() => {
    const mq = window.matchMedia(PHONE_MQ);
    const on = () => setPhone(mq.matches);
    on();
    mq.addEventListener("change", on);
    try {
      setTab(localStorage.getItem(TAB_KEY));
    } catch {
      // 覚えた列が読めなければ先頭
    }
    const task = new URLSearchParams(window.location.search).get("task");
    if (task) setFocusTask(task);
    return () => mq.removeEventListener("change", on);
  }, []);

  // 今夜の順番(#1759)が済むまで、AI の列の代わりに件数だけを出す。「それでも、いま開く」は、この画面にいる間だけ効く
  const evening = useEvening();
  const [peek, setPeek] = useState(false);
  const gated = evening.gate && !peek;
  // 夜の始めの1回は、順番が読めるまで列を出さない(読んだ後に列が消えると、目に付いた物を押してしまう)
  const [night, setNight] = useState(false);
  useEffect(() => setNight(eveningPhase(new Date()) === "on"), []);
  const holding = night && !evening.ready;
  const hidden = gated || holding;

  const loadSeq = useRef(0);
  const load = useCallback(async () => {
    const my = ++loadSeq.current;
    // 数は一覧と別に読む(読めなくても、やりとりは出す)
    void fetchWithTimeout("/api/ai-changes/count")
      .then((r) => (r.ok ? (r.json() as Promise<{ unseen: number }>) : null))
      .then((d) => {
        if (d && my === loadSeq.current) setChangesUnseen(d.unseen);
      })
      .catch(() => {});
    void fetchWithTimeout("/api/clone/count")
      .then((r) => (r.ok ? (r.json() as Promise<{ pending: number }>) : null))
      .then((d) => {
        if (d && my === loadSeq.current) setClonePending(d.pending);
      })
      .catch(() => {});
    try {
      const res = await fetchWithTimeout("/api/ai-feed");
      if (my !== loadSeq.current) return;
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json()) as { columns: FeedColumn[] };
      setColumns(data.columns);
      setFailed(false);
    } catch {
      if (my === loadSeq.current) setFailed(true);
    }
  }, [router]);
  useEffect(() => {
    void load();
    const on = () => void load();
    window.addEventListener(REFRESH_EVENT, on);
    return () => window.removeEventListener(REFRESH_EVENT, on);
  }, [load]);
  // 返事を待ちながら書くので、書いている間も取り直す(下書きは端末に残している)
  usePolling(load, 15000, { whileEditing: true });

  // スマホで「受付」のタブを開いている時は、AI の列を出さない(#1156)
  const chatTab = phone && tab === CHAT_TAB;
  const active = columns?.find((c) => c.id === tab)?.id ?? columns?.[0]?.id ?? null;
  const visibleIds = useMemo(
    // 件数だけにしている間は、読んだことにしない
    () => (columns && !hidden ? (phone ? (active && !chatTab ? [active] : []) : columns.map((c) => c.id)) : []),
    [columns, phone, active, chatTab, hidden]
  );

  // 見えている列は今読んだことにする。印は、その列を初めて見た時点の値で付ける
  useEffect(() => {
    if (!columns || !visibleIds.length) return;
    const stored = readJson(SEEN_KEY);
    setSeenAtOpen((prev) => {
      const missing = visibleIds.filter((id) => !(id in prev));
      if (!missing.length) return prev;
      const next = { ...prev };
      for (const id of missing) next[id] = stored[id] ?? dayAgo;
      return next;
    });
    writeSeen(visibleIds, new Date().toISOString());
    setSeenNow(readJson(SEEN_KEY));
  }, [columns, visibleIds, dayAgo]);

  // ＋ボタン(MobileQuickAdd)は、開いているAIへ頼む形で開く
  useEffect(() => {
    if (!active) return;
    try {
      sessionStorage.setItem(AI_ACTIVE_KEY, active);
    } catch {
      // ＋は名指しなしで開く
    }
  }, [active]);

  // 新着: AIの最後の発言が、読んだ時刻より後に届き、あなたの最後の発言より後に書かれた
  const newer = (t: FeedThread, base: string) => !!t.lastAiAt && (t.newAt ?? t.lastAiAt) > base && t.lastAiAt > (t.lastHumanAt ?? "");
  const isUnread = (c: FeedColumn, t: FeedThread) => newer(t, seenAtOpen[c.id] ?? seenNow[c.id] ?? dayAgo);
  const tabHasNew = (c: FeedColumn) => (c.id !== active || chatTab) && c.threads.some((t) => newer(t, seenNow[c.id] ?? dayAgo));
  const mineCount = (c: FeedColumn) => c.threads.filter(isMine).length;

  const pickTab = (id: string) => {
    setTab(id);
    try {
      localStorage.setItem(TAB_KEY, id);
    } catch {
      // 覚えられなくても切り替えはできる
    }
  };

  // 通知から開いた時: そのやりとりのある列を出し、そこまで送って印を付ける。列に無ければ詳細を開く
  useEffect(() => {
    if (!focusTask || !columns || holding) return;
    const col = columns.find((c) => c.threads.some((t) => t.task.id === focusTask));
    setFocusTask(null);
    try {
      window.history.replaceState(null, "", "/ai");
    } catch {
      // 残っても害はない(開き直すと同じ所へ送るだけ)
    }
    // 件数だけにしている間も、知らせから開いた1件は、そのまま開く
    if (!col || gated) {
      openTask(focusTask);
      return;
    }
    pickTab(col.id);
    setFlash(focusTask);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => document.getElementById(`ai-thread-${focusTask}`)?.scrollIntoView({ block: "center", behavior: "smooth" }))
    );
    window.setTimeout(() => setFlash(null), 2400);
  }, [focusTask, columns, holding, gated]);

  // 続きの依頼(#N「…」の続き)から、元のやりとりを開く
  const bySeq = useMemo(() => {
    const m = new Map<number, ApiTask>();
    for (const c of columns ?? []) for (const t of c.threads) if (t.task.seq != null) m.set(t.task.seq, t.task);
    return m;
  }, [columns]);

  const shown = columns ? (phone ? (chatTab ? [] : columns.filter((c) => c.id === active)) : columns) : [];

  /** 今夜の順番に入れてある物。件数に数えない */
  const inOrder = useMemo(() => new Set([...(evening.view?.items ?? []), ...(evening.view?.last ?? []).flatMap((l) => l.task ?? [])].map((it) => it.taskId)), [evening.view]);

  // 定期の仕事の記録(#596)。上の欄に最後の時刻を出し、押すと一覧を開く
  const jobRuns = useJobRuns();
  const [jobRunsOpen, setJobRunsOpen] = useState(false);

  // スマホでは、列の上の欄(状況と頼む欄)をタブのすぐ下に残す。タブは折り返すので高さを測る(#338)
  const tabsRef = useRef<HTMLDivElement>(null);
  const [tabsH, setTabsH] = useState(0);
  useEffect(() => {
    const el = tabsRef.current;
    if (!el) {
      setTabsH(0);
      return;
    }
    const ro = new ResizeObserver(() => setTabsH(Math.round(el.getBoundingClientRect().height)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [phone, columns?.length]);

  // PC の列は、画面の残りの高さに合わせ、画面(ページ)は動かさない(#750)。
  // 上の今日の3つ(#730)・定期の仕事の一覧は高さが変わるので、列の上端の位置を測って CSS に渡す(--ai-top)。
  // 上の物の高さが変わったら測り直す(依存図の --deps-top と同じ)
  const colsRef = useRef<HTMLDivElement>(null);
  const colsShown = !!columns && columns.length > 0 && (!hidden || chatTab);
  useEffect(() => {
    const el = colsRef.current;
    if (!el) return;
    const fit = () => {
      const top = Math.round(el.getBoundingClientRect().top + window.scrollY);
      if (el.style.getPropertyValue("--ai-top") !== `${top}px`) el.style.setProperty("--ai-top", `${top}px`);
    };
    fit();
    const ro = new ResizeObserver(fit);
    const inner = el.closest(".content-inner");
    if (inner) ro.observe(inner);
    window.addEventListener("resize", fit);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, [colsShown, phone]);

  return (
    <div className="ai-page">
      <div className="page-header">
        <h1 className="view-title">AI</h1>
        <div className="header-tools">
          {!phone && (
            <button type="button" className="btn small" aria-pressed={chatOn} onClick={() => toggleChat()} title={`${secretary}と話す窓を開く・閉じる`}>
              {secretary}と話す
              <ChiefAskCount />
            </button>
          )}
          <Link href="/ai/changes" className="btn small ai-changes-link" title="AI があなたのタスクと日の注記に、足した・変えた・消した物">
            AI が変えた物{changesUnseen !== null ? `(${changesUnseen})` : ""}
          </Link>
          <Link href="/clone" className="btn small clone-link" title={`${secretary}の画面。育ちの記録・やりたい事の表の案・AI の質問と報告への答えの下書き`}>
            {secretary}
            {clonePending > 0 ? `(${clonePending})` : ""}
          </Link>
          <JobRunsChip runs={jobRuns} open={jobRunsOpen} onToggle={() => setJobRunsOpen((v) => !v)} />
          <AttentionBell />
        </div>
      </div>
      {/* 夜の0時〜朝7時は、AI の報告と質問を朝まで預かる(#1748)。件数と「今夜は続ける」だけを出す */}
      <NightBand />
      {/* 定期の仕事の記録(#596)。開いた時だけ、やりとりの上に出す */}
      {jobRunsOpen && jobRuns.length > 0 && <JobRunsPanel runs={jobRuns} />}
      {/* 今週と今年の目標(#730・#1171)。今日の3つは #1477 でやめ、目標だけを残した。
          AI画面では、スマホで1行にたたむ(頼む欄を画面の下へ押し出さない)。今日やるは、上の1行に出る */}
      <GoalsCard fold />
      {phone && columns && columns.length > 0 && (
        <div ref={tabsRef} className="seg-control ai-tabs" role="tablist" aria-label="頼む相手">
          <button
            type="button"
            role="tab"
            aria-selected={chatTab}
            className={chatTab ? "on" : ""}
            onClick={() => pickTab(CHAT_TAB)}
          >
            {secretary}
            <ChiefAskCount />
          </button>
          {/* 件数だけにしている間は、相手ごとに分けても同じ札が出るだけなので、1つにまとめる */}
          {hidden && (
            <button type="button" role="tab" aria-selected={!chatTab} className={chatTab ? "" : "on"} onClick={() => pickTab(active ?? columns[0].id)}>
              AI から届いた物
            </button>
          )}
          {(hidden ? [] : columns).map((c) => {
            const n = mineCount(c);
            const dot = tabHasNew(c);
            return (
              <button
                key={c.id}
                type="button"
                role="tab"
                aria-selected={c.id === active && !chatTab}
                aria-label={`${c.label}${n > 0 ? ` あなたの番 ${n}件` : ""}${dot ? " 新着あり" : ""}`}
                className={c.id === active && !chatTab ? "on" : ""}
                onClick={() => pickTab(c.id)}
              >
                {c.label}
                {n > 0 && <span className="ai-mine-count">{n}</span>}
                {dot && <span className="ai-tab-dot" aria-hidden />}
              </button>
            );
          })}
        </div>
      )}
      {evening.gate && peek && !chatTab && (
        <div className="evening-peeking" role="status">
          今夜の順番が、まだ残っています
          <button type="button" className="link-btn evening-hide" onClick={() => setPeek(false)}>
            件数だけに戻す
          </button>
        </div>
      )}
      {failed && columns && (
        <div className="ai-stale" role="status">
          最新の状態を読めませんでした
          <button type="button" className="btn small" onClick={() => void load()}>
            読み直す
          </button>
        </div>
      )}
      {failed && !columns ? (
        <div className="empty">
          読み込めませんでした。電波の良い所で読み直してください
          <div>
            <button type="button" className="btn small" onClick={() => void load()}>
              読み直す
            </button>
          </div>
        </div>
      ) : !columns || (holding && !chatTab) ? (
        <div className="empty">読み込み中…</div>
      ) : columns.length === 0 ? (
        <div className="empty">呼び名のあるAIがいません。設定でAIに呼び名を付けると、ここに並びます</div>
      ) : gated && !chatTab ? (
        <EveningGate
          evening={evening}
          waiting={columns.flatMap((c) => c.threads).filter((t) => isMine(t) && !inOrder.has(t.task.id)).length}
          onBack={() => router.push("/")}
          onPeek={() => {
            setPeek(true);
            window.scrollTo(0, 0);
          }}
        />
      ) : (
        <div ref={colsRef} className="ai-cols" style={{ "--ai-cols": phone ? 1 : shown.length } as React.CSSProperties}>
          {chatTab && <ChatPanel phone />}
          {shown.map((c) => (
            <Column
              key={c.id}
              col={c}
              phone={phone}
              stickyTop={phone ? tabsH : 0}
              mine={mineCount(c)}
              isUnread={(t) => isUnread(c, t)}
              flash={flash}
              bySeq={bySeq}
              onChange={load}
            />
          ))}
        </div>
      )}
      {/* PC の受付は、AI の列の幅を変えないよう、右側に重ねる窓にする(列に足すと、1280px で AI の列が約150px になり題名が消えた)。
          窓は、どの画面からも開けるよう、外側(components/ChatDock.tsx)に1つだけ置く(#1170) */}
    </div>
  );
}

function Column({
  col,
  phone,
  stickyTop,
  mine,
  isUnread,
  flash,
  bySeq,
  onChange,
}: {
  col: FeedColumn;
  phone: boolean;
  /** 上に残す欄を、どこで止めるか(スマホはタブの下) */
  stickyTop: number;
  mine: number;
  isUnread: (t: FeedThread) => boolean;
  flash: string | null;
  bySeq: Map<number, ApiTask>;
  onChange: () => void;
}) {
  const [showDone, setShowDone] = useState(false);
  const [showLater, setShowLater] = useState(false);
  const [showYours, setShowYours] = useState(false);
  const [showWaiting, setShowWaiting] = useState(false);
  const [showAside, setShowAside] = useState(false);
  // 「あとで」の行のうち、開いて全文を出している物(#998)
  const [asideOpenIds, setAsideOpenIds] = useState<ReadonlySet<string>>(() => new Set());
  const toggleAside = (id: string, open?: boolean) =>
    setAsideOpenIds((cur) => {
      const next = new Set(cur);
      if (open ?? !next.has(id)) next.add(id);
      else next.delete(id);
      return next;
    });
  const byNew = (a: FeedThread, b: FeedThread) => b.lastAt.localeCompare(a.lastAt);
  const mineList = col.threads.filter(isMine).sort((a, b) => (MINE_ORDER[a.phase] ?? 9) - (MINE_ORDER[b.phase] ?? 9) || byNew(a, b));
  // 報告に返した物(#714)も、AIが返すまでは AIの番に置く
  const aiList = col.threads.filter((t) => t.phase === "ai" || t.phase === "replied").sort(byNew);
  // 予定日の近い順。予定日まで誰も動かないので、AIの番から外してたたむ(#274)
  const laterList = col.threads
    .filter((t) => t.phase === "later")
    .sort((a, b) => (a.task.scheduledDate ?? "").localeCompare(b.task.scheduledDate ?? "") || byNew(a, b));
  const doneList = col.threads.filter((t) => t.phase === "done").sort(byNew);
  // 自分で続ける物(人間の担当で開いている)。AIの番に出ていた(#306)
  const yoursList = col.threads.filter((t) => t.phase === "yours").sort(byNew);
  // 手続きを待っている物(#460)。あなたの番から外してたたむ。手続きが終わるか、AIが書くと戻る
  const waitingList = col.threads.filter((t) => t.phase === "waiting").sort(byNew);
  // 「あとで」にしまった物(#998)。AI か人間が書くか、次の朝に元の番へ戻る。1行ずつ並べ、押すと全文を開く
  const asideList = col.threads.filter((t) => t.phase === "aside").sort(byNew);
  // 「あとで」から出た物(戻した・AIが書いた・朝になった)は、開いていた印を忘れる。しまい直した時に、開いたまま出さない
  const asideKey = asideList.map((t) => t.task.id).join(",");
  useEffect(() => {
    const ids = new Set(asideKey ? asideKey.split(",") : []);
    setAsideOpenIds((cur) => {
      const next = new Set([...cur].filter((id) => ids.has(id)));
      return next.size === cur.size ? cur : next;
    });
  }, [asideKey]);
  // 通知から開いた完了済み・予定日待ちのやりとりは、たたんだ中に隠さない
  const doneOpen = showDone || doneList.some((t) => t.task.id === flash);
  const laterOpen = showLater || laterList.some((t) => t.task.id === flash);
  const yoursOpen = showYours || yoursList.some((t) => t.task.id === flash);
  const waitingOpen = showWaiting || waitingList.some((t) => t.task.id === flash);
  const asideOpen = showAside || asideList.some((t) => t.task.id === flash);
  const asideShown = (t: FeedThread) => asideOpenIds.has(t.task.id) || t.task.id === flash;
  // 列の並び。選んだ報告が消えて次が上がった直後や、読み直しで並びが替わった直後の押下を捨てる(26回目)
  const settled = useSettleGuard(
    [
      ...mineList,
      ...(waitingOpen ? waitingList : []),
      ...aiList,
      ...(asideOpen ? asideList.filter(asideShown) : []),
      ...(laterOpen ? laterList : []),
      ...(yoursOpen ? yoursList : []),
      ...(doneOpen ? doneList : []),
    ]
      .map((t) => `${t.task.id}:${t.phase}`)
      .join(",")
  );
  // 上に残す欄の高さ。状況の一覧から飛んだ時、見出しがこの欄の下に隠れないようにする
  const topRef = useRef<HTMLDivElement>(null);
  const [topH, setTopH] = useState(0);
  useEffect(() => {
    const el = topRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setTopH(Math.round(el.getBoundingClientRect().height)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // 今日やる(#1477)の日。朝4時を跨いだら、前の日の旗の印が消える(#1784)
  const day = useTodayKey();
  const secId = (key: string) => `ai-sec-${col.id.replace(/[^\w-]/g, "_")}-${key}`;
  const sections = [
    { key: "mine", label: "あなたの番", list: mineList },
    { key: "waiting", label: "待っている", list: waitingList },
    { key: "ai", label: "AIの番", list: aiList },
    { key: "aside", label: "あとで", list: asideList },
    { key: "later", label: "予定日待ち", list: laterList },
    { key: "yours", label: "自分で続ける", list: yoursList },
    { key: "done", label: "完了", list: doneList },
  ].filter((x) => x.key === "mine" || x.list.length > 0);
  // 分類のボタンで開いている、タスクの一覧(#345)。もう一度押すか、ほかの分類を押すと替わる
  const [openKey, setOpenKey] = useState<string | null>(null);
  const open = sections.find((x) => x.key === openKey) ?? null;
  const listId = `ai-jump-list-${col.id.replace(/[^\w-]/g, "_")}`;
  /**
   * 一覧の1行から、そのタスクの画面(モーダル)を開く(#1094。前は下のやりとりへ飛んでいた)。
   * 一覧の並びを渡すので、モーダルの「次へ」で同じ一覧を順に見られる。一覧は開いたまま残す(閉じた後に次の行を選べる)
   */
  const openRow = (list: FeedThread[], t: FeedThread) => openTask(t.task.id, t.task, list.map((x) => x.task.id));
  const thread = (t: FeedThread, compact: boolean) => (
    <Thread key={t.task.id} col={col} t={t} day={day} compact={compact} unread={isUnread(t)} flash={flash === t.task.id} bySeq={bySeq} onDone={onChange} settled={settled} />
  );

  return (
    <section className="ai-col" aria-label={col.label} style={{ "--ai-top-h": `${stickyTop + topH}px` } as React.CSSProperties}>
      {/* 頼む欄と状況の一覧は、スクロールしても上に残す(#338) */}
      <div ref={topRef} className="ai-col-top" style={{ top: stickyTop }}>
        {!phone && (
          <h2 className="ai-col-title">
            {col.label}
            {mine > 0 && (
              <span className="ai-mine-count" aria-label={`あなたの番 ${mine}件`}>
                {mine}
              </span>
            )}
            {col.lastActiveAt && <span className="ai-col-active">最後の動き {when(col.lastActiveAt)}</span>}
            {col.waiting && <span className="ai-col-wait">返事待ち {col.waiting.count}件({when(col.waiting.since)}から)</span>}
          </h2>
        )}
        {phone && col.lastActiveAt && <div className="ai-col-active">{col.label}の最後の動き {when(col.lastActiveAt)}</div>}
        {/* 返事の遅れを外から見る(#814 の D)。通知は足さず、ここに出すだけ */}
        {phone && col.waiting && (
          <div className="ai-col-wait">
            あなたのコメントへの返事待ち {col.waiting.count}件({when(col.waiting.since)}から)
          </div>
        )}
        {col.threads.length > 0 && (
          <nav className="ai-jump" aria-label={`${col.label}の状況`} onKeyDown={(e) => e.key === "Escape" && setOpenKey(null)}>
            {sections.map((x) => (
              <button
                key={x.key}
                type="button"
                className={`ai-jump-item ${x.key}${x.list.length > 0 ? "" : " zero"}${openKey === x.key ? " on" : ""}`}
                aria-expanded={openKey === x.key}
                aria-controls={openKey === x.key ? listId : undefined}
                onClick={() => setOpenKey((k) => (k === x.key ? null : x.key))}
              >
                {x.label}
                <span className="ai-jump-n">{x.list.length}</span>
                <span className="ai-jump-chev" aria-hidden="true">
                  {openKey === x.key ? "▴" : "▾"}
                </span>
              </button>
            ))}
          </nav>
        )}
        {open && (
          <ul id={listId} className="ai-jump-list" aria-label={`${open.label}のタスク`} onKeyDown={(e) => e.key === "Escape" && setOpenKey(null)}>
            {open.list.length === 0 && <li className="ai-jump-empty">いま答える物はありません</li>}
            {open.list.map((t) => (
              <li key={t.task.id}>
                <button type="button" className="ai-jump-row" onClick={() => openRow(open.list, t)}>
                  <span className="ai-thread-seq">#{t.task.seq}</span>
                  <TodaySign task={t.task} day={day} />
                  <VoiceSign on={t.voice} />
                  <span className="ai-jump-title">{t.task.title}</span>
                  <span className={`ai-jump-turn turn-${t.phase}`}>{shortTurn(t)}</span>
                  <span className="ai-count">{t.counts?.total ?? 0}回</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <AskBox col={col} onSent={onChange} />
      </div>
      {col.threads.length === 0 ? (
        <div className="ai-empty">まだやりとりはありません。上の欄から頼むと、ここに並びます</div>
      ) : (
        <>
          <h3 id={secId("mine")} className="ai-section">
            あなたの番 <span className="ai-section-n">{mineList.length}</span>
          </h3>
          {mineList.length === 0 ? <div className="ai-empty">いま答える物はありません</div> : mineList.map((t) => thread(t, false))}
          {waitingList.length > 0 && (
            <>
              <button id={secId("waiting")} type="button" className="ai-section ai-section-toggle" aria-expanded={waitingOpen} onClick={() => setShowWaiting((v) => !v)}>
                待っている <span className="ai-section-n">{waitingList.length}</span>
                <span className="ai-section-hint">{waitingOpen ? "たたむ" : "開く"}</span>
              </button>
              {waitingOpen && waitingList.map((t) => thread(t, false))}
            </>
          )}
          {aiList.length > 0 && (
            <>
              <h3 id={secId("ai")} className="ai-section">
                AIの番 <span className="ai-section-n">{aiList.length}</span>
              </h3>
              {aiList.map((t) => thread(t, true))}
            </>
          )}
          {asideList.length > 0 && (
            <>
              <button id={secId("aside")} type="button" className="ai-section ai-section-toggle" aria-expanded={asideOpen} onClick={() => setShowAside((v) => !v)}>
                あとで <span className="ai-section-n">{asideList.length}</span>
                <span className="ai-section-hint">{asideOpen ? "たたむ" : "開く"}</span>
              </button>
              {asideOpen && (
                <ul className="ai-aside-list" aria-label={`${col.label}の「あとで」`}>
                  {asideList.map((t) => {
                    const shown = asideShown(t);
                    return (
                      <li key={t.task.id} className="ai-aside-item">
                        <button type="button" className="ai-jump-row ai-aside-row" aria-expanded={shown} onClick={() => toggleAside(t.task.id)}>
                          <span className="ai-thread-seq">#{t.task.seq}</span>
                          <TodaySign task={t.task} day={day} />
                          <VoiceSign on={t.voice} />
                          <span className="ai-jump-title">{t.task.title}</span>
                          <span className={`ai-jump-turn turn-${t.heldPhase ?? "ai"}`}>{shortTurn({ ...t, phase: t.heldPhase ?? "ai" })}</span>
                        </button>
                        {shown && thread(t, false)}
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
          {laterList.length > 0 && (
            <>
              <button id={secId("later")} type="button" className="ai-section ai-section-toggle" aria-expanded={laterOpen} onClick={() => setShowLater((v) => !v)}>
                予定日待ち <span className="ai-section-n">{laterList.length}</span>
                <span className="ai-section-hint">{laterOpen ? "たたむ" : "開く"}</span>
              </button>
              {laterOpen && laterList.map((t) => thread(t, true))}
            </>
          )}
          {yoursList.length > 0 && (
            <>
              <button id={secId("yours")} type="button" className="ai-section ai-section-toggle" aria-expanded={yoursOpen} onClick={() => setShowYours((v) => !v)}>
                自分で続ける <span className="ai-section-n">{yoursList.length}</span>
                <span className="ai-section-hint">{yoursOpen ? "たたむ" : "開く"}</span>
              </button>
              {yoursOpen && yoursList.map((t) => thread(t, true))}
            </>
          )}
          {doneList.length > 0 && (
            <>
              <button id={secId("done")} type="button" className="ai-section ai-section-toggle" aria-expanded={doneOpen} onClick={() => setShowDone((v) => !v)}>
                完了 <span className="ai-section-n">{doneList.length}</span>
                <span className="ai-section-hint">{doneOpen ? "たたむ" : "開く"}</span>
              </button>
              {doneOpen && doneList.map((t) => thread(t, true))}
            </>
          )}
          {col.more > 0 && <div className="ai-empty">古いやりとり {col.more}件は出していません。タスクの一覧で探せます</div>}
        </>
      )}
    </section>
  );
}

/** 列の上の「頼む」欄。書くと、そのAIの名指しタスクになる。触るまでは1行にたたむ */
function AskBox({ col, onSent, followUp, onCancel }: { col: FeedColumn; onSent: () => void; followUp?: ApiTask; onCancel?: () => void }) {
  const key = followUp ? `follow:${followUp.id}` : `ask:${col.id}`;
  const [text, setText, reloadText] = useDraft(key);
  const [posting, setPosting] = useState(false);
  // 添える写真とファイル(#427・#1794)。本文と一緒に1回で送る
  const attach = useAttach(key, {
    button: "頼む",
    lost: `${col.label}への依頼を送れませんでした。書いた文は残っています。もう一度添えて送ってください`,
    lostUnsure: `${col.label}への依頼が、届いたか分かりません。AI の画面で、出ているかを確かめてください`,
    onSentElsewhere: reloadText,
  });
  const busy = posting || attach.locked;
  // 書き始めたら送るボタンを出す。フォーカスの出入りでは開閉しない(外を押した瞬間に縮み、押した所がずれた)
  const expanded = !!followUp || !!text.trim() || attach.any || attach.locked || !!attach.files.error || !!attach.picks.error;
  // この依頼で使う AI のモデルと effort(#1061)。空は「指定なし」。頼んだら空に戻す(次の依頼に黙って引き継がない)
  const [aiModel, setAiModel] = useState("");
  const [aiEffort, setAiEffort] = useState("");
  // 応答が無かった時の押し直しで、同じ依頼を2件作らない
  const clientId = useRef<string | null>(null);
  const keep = { onPointerDown: (e: React.PointerEvent) => e.preventDefault() };

  const send = async () => {
    if (!text.trim() || busy || attach.blocked) return;
    setPosting(true);
    const { title, description } = splitAsk(text);
    // 終わったタスクの続きは、新しいタスクにして元の番号を書く(終わった物へのコメントは、AIの作業キューに出ない)
    const desc = followUp ? [`#${followUp.seq}「${followUp.title}」の続き`, description].filter(Boolean).join("\n\n") : description;
    // 続きは元のプロジェクトだけを引き継ぐ(元に無ければ付けない)
    const project = followUp ? followUp.project : col.project;
    clientId.current ??= newClientId();
    const task = {
      title,
      description: desc,
      status: "todo",
      assigneeType: "ai",
      assigneeId: col.id,
      ...(project ? { project } : {}),
      ...(aiModel ? { aiModel } : {}),
      ...(aiEffort ? { aiEffort } : {}),
    };
    const attached = attach.any ? `(${attach.words()}を添えた)` : "";
    const sent = (data: { task?: { seq?: number } } | null) => {
      clientId.current = null;
      setText("");
      attach.clear();
      const run = aiRunLabel({ aiModel, aiEffort });
      setAiModel("");
      setAiEffort("");
      showToast({ text: `#${data?.task?.seq ?? ""} を${col.label}に頼みました${run ? `(${run})` : ""}${attached}` });
      onSent();
      window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
    };
    try {
      if (attach.any || attach.unsure) {
        // 送れなかった訳は、欄の中に出る
        // 2件にしない番号は、送りの番号から作る(app/api/tasks/route.ts)
        await attach.send("/api/tasks", { task: JSON.stringify(task) }, sent);
        return;
      }
      const res = await fetchWithTimeout("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...task, clientId: clientId.current }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error((data as { error?: string } | null)?.error ?? String(res.status));
      sent(data);
    } catch (e) {
      showToast({ text: `頼めませんでした: ${netError(e)}`, tone: "error" });
      onSent();
    } finally {
      setPosting(false);
    }
  };
  return (
    <div className={`ai-ask${followUp ? " follow" : ""}${expanded ? " open" : ""}${attach.dropping ? " dropping" : ""}`} {...attach.drop}>
      {/* たたんだ欄の横にも写真とファイルのボタンを出す。書く前に写真から始められる(#428)。フォーカスでは開かない(外を押すと縮み、押した所がずれた) */}
      <div className="ai-ask-row">
        <AutoTextarea
          value={text}
          autoFocus={!!followUp}
          onChange={(e) => setText(e.target.value)}
          readOnly={attach.locked}
          onPaste={attach.paste}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void send();
            }
          }}
          placeholder={followUp ? "続けて頼むこと(1行目が題名)" : `${col.label}に頼む`}
          aria-label={followUp ? `#${followUp.seq} の続きを${col.label}に頼む` : `${col.label}に頼む`}
          minHeight={expanded ? 64 : 40}
        />
        {!expanded && <AttachButtons attach={attach} what={`${col.label}への依頼`} compact />}
      </div>
      {expanded && <AttachList attach={attach} />}
      {expanded && (
        <div className="ai-ask-foot">
          <span className="ai-hint">
            終わったら報告が届きます。完了にするかは選んで決めます
            {!followUp && "。1行目が題名"}
          </span>
          {/* この依頼で使うモデルと effort(#1061)。受けた AI が、その設定で作業用の子の会話を立てる */}
          <span className="ai-run-picks">
            <select value={aiModel} disabled={attach.locked} onChange={(e) => setAiModel(e.target.value)} aria-label="この依頼で使う AI のモデル" title="指定なしは、受けた AI の設定のまま">
              <option value="">モデル: 指定なし</option>
              {AI_MODELS.map((m) => (
                <option key={m} value={m}>
                  モデル: {AI_MODEL_LABELS[m]}
                </option>
              ))}
            </select>
            <select value={aiEffort} disabled={attach.locked} onChange={(e) => setAiEffort(e.target.value)} aria-label="この依頼で使う effort" title="上げると、時間も使用量も増えます">
              <option value="">effort: 指定なし</option>
              {AI_EFFORTS.map((x) => (
                <option key={x} value={x}>
                  effort: {x}
                </option>
              ))}
            </select>
          </span>
          <span className="ai-reply-btns">
            <AttachButtons attach={attach} what={`${col.label}への依頼`} />
            {onCancel && (
              <button type="button" className="btn small" onClick={onCancel} disabled={attach.mine}>
                やめる
              </button>
            )}
            <button type="button" {...keep} className="btn small primary" disabled={!text.trim() || busy || attach.blocked} onClick={() => void send()}>
              {busy ? sendingLabel(attach.sending) : "頼む"}
            </button>
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * やりとりの1件。長い本文は数行でたたむ。
 * full の時(あなたの番で、判断する最後の本文)は、たたまずに全文を出す(#273)
 */
function Message({ m, bySeq, full = false }: { m: FeedMessage; bySeq: Map<number, ApiTask>; full?: boolean }) {
  const [open, setOpen] = useState(false);
  const text = m.text.replace(/^✅ 完了報告\n/, "").replace(/^🔙 差し戻し:\s*/, "");
  const long = !full && (text.length > 280 || text.split("\n").length > 8);
  const folded = long && !open;
  const secretary = useSecretaryName();
  const ai = actorInfo(m.actor, secretary).label;
  const who =
    m.kind === "request"
      ? "あなたの依頼"
      : m.kind === "reject"
        ? "あなたの続けての依頼"
        : m.kind === "report"
          ? `${ai}の完了報告`
          : m.kind === "question"
            ? `${ai}の質問`
            : m.penned === "secretary"
              ? `${secretary}(あなたが押した)`
            : m.penned
              ? `あなた(${m.penned === "talk" ? TALK_MARK : VOICE_MARK})`
              : m.actor === "human"
              ? "あなた"
              : ai;
  // 続きの依頼は、元のやりとりを開けるようにする
  const origin = m.kind === "request" ? text.match(/^#(\d+)「/) : null;
  const originTask = origin ? bySeq.get(Number(origin[1])) : undefined;
  return (
    <div className={`ai-msg ${m.actor === "human" ? "me" : "ai"} kind-${m.kind}`}>
      <div className="ai-msg-head">
        <span className="ai-msg-who">{who}</span>
        <time dateTime={m.at}>{when(m.at)}</time>
      </div>
      {originTask && (
        <button type="button" className="ai-link" onClick={() => openTask(originTask.id, originTask)}>
          元の #{originTask.seq} を開く
        </button>
      )}
      <DecidedLine text={m.decided} />
      {/* たたんだ本文は、どこを押しても開く(小さな「続きを読む」を毎回狙わせていた。#273) */}
      <div
        className={`ai-msg-body${folded ? " clamp" : ""}`}
        {...(folded
          ? {
              role: "button",
              tabIndex: 0,
              "aria-label": "続きを読む",
              onClick: () => setOpen(true),
              onKeyDown: (e: React.KeyboardEvent) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setOpen(true);
                }
              },
            }
          : {})}
      >
        <CommentBody text={text} />
      </div>
      {long && (
        <button type="button" className="ai-more" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? "たたむ ▴" : "続きを読む ▾"}
        </button>
      )}
      {m.question?.answer != null && (
        <div className="ai-answered">
          {m.question.answeredBy === "clone" ? `${secretary}の答え` : "あなたの答え"}: {hideAttachmentHint(m.question.answer)}
        </div>
      )}
    </div>
  );
}

type Box = null | "reply" | "answer" | "reject" | "follow" | "prep" | "wait";

function Thread({
  col,
  t,
  day,
  compact,
  unread,
  flash,
  bySeq,
  onDone,
  settled,
}: {
  col: FeedColumn;
  t: FeedThread;
  /** 今日やる(#1477)の日。旗が今日の物かを見る */
  day: string;
  compact: boolean;
  unread: boolean;
  flash: boolean;
  bySeq: Map<number, ApiTask>;
  onDone: () => void;
  /** 並びが替わった直後か。替わった直後の押下は、次のやりとりに当たるので捨てる */
  settled: () => boolean;
}) {
  const task = t.task;
  const [posting, setPosting] = useState(false);
  const [draft, setDraft, reloadDraft] = useDraft(`thread:${task.id}`);
  const [box, setBox] = useState<Box>(null);
  const [pick, setPick] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  // クローンの下書き(#1261)の「直して送る」で開いた時の、下書きの番号(送る時に添え、直したかを数える)
  const [cloneFrom, setCloneFrom] = useState<number | null>(null);
  // 返信・答え・続けての依頼に添える写真とファイル(#427・#1794)。留めは、タスクの窓のコメントと同じ鍵にする(両方から同時に送らせない)
  const attach = useAttach(task.id, {
    button: "送る",
    lost: `#${task.seq} に送れませんでした。書いた文は残っています。もう一度添えて送ってください`,
    lostUnsure: `#${task.seq} に届いたか分かりません。開いて、出ているかを確かめてください`,
    onSentElsewhere: reloadDraft,
  });
  const busy = posting || attach.locked;
  // 報告の「決める事」(#1625)で押して、送る前に待っている間
  const [pickHeld, setPickHeld] = useState(false);

  const call = async (url: string, method: "POST" | "PATCH" | "DELETE", body: unknown, keepalive = false) => {
    const res = await fetchWithTimeout(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), ...(keepalive ? { keepalive } : {}) });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(data?.error ?? String(res.status));
    // 答え・報告の選び方が秘書の案と違ったら、一言の訳を書ける欄を出す(#1439。返事の口だけが differedDraft を付ける)
    askDraftReason(data, task.seq);
    return data;
  };
  /** 写真やファイルを添えて送る(#427・#430・#440・#1794)。文と一緒に1回で送る。送れなかった訳は、欄の中に出る */
  const sendAttached = async (url: string, fields: Record<string, string>, button: string, ok: (what: string) => string) => {
    const text = ok(attach.any ? `(${attach.words()}を添えた)` : "");
    setPosting(true);
    try {
      await attach.send(url, fields, (data) => {
        // 秘書の案と違えば、上と同じく訳の欄を出す
        askDraftReason(data, task.seq);
        showToast({ text });
        setDraft("");
        closeBox();
      }, button);
    } finally {
      setPosting(false);
      onDone();
      window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
    }
  };
  /** 送って、知らせて、読み直す。失敗した時も読み直す(他の端末で済んでいた時に、古い表示のまま押し直させない) */
  const run = async (fn: () => Promise<unknown>, ok: string, undo?: () => Promise<unknown>) => {
    if (busy) return false;
    setPosting(true);
    try {
      await fn();
      showToast({
        text: ok,
        ...(undo
          ? {
              action: {
                label: "取り消す",
                run: () => {
                  void undo()
                    .then(() => showToast({ text: `#${task.seq} を元に戻しました` }))
                    .catch((e) => showToast({ text: `戻せませんでした: ${netError(e)}`, tone: "error" }))
                    .finally(() => {
                      onDone();
                      window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
                    });
                },
              },
            }
          : {}),
      });
      return true;
    } catch (e) {
      showToast({ text: netError(e), tone: "error" });
      return false;
    } finally {
      setPosting(false);
      onDone();
      window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
    }
  };
  const closeBox = () => {
    setBox(null);
    setPick(null);
    setCloneFrom(null);
    attach.clear();
  };
  const done = async (ok: boolean) => {
    if (!ok) return;
    setDraft("");
    closeBox();
  };

  const answer = async (text: string, fromDraft: number | null = null) =>
    done(await run(() => call(`/api/questions/${t.openQuestionId}/answer`, "POST", { answer: text, ...(fromDraft ? { fromDraft } : {}) }), `#${task.seq} に答えました`));
  // 「ほかの答えを書く」は写真とファイルも添えられる(#440・#1794)
  const sendAnswer = async () => {
    // 写真を縮めている間も止める(Ctrl+Enter で、文だけが先に届いた)
    if (busy || attach.blocked) return;
    if (attach.any || attach.unsure) return sendAttached(`/api/questions/${t.openQuestionId}/answer`, { answer: draft.trim(), ...(cloneFrom ? { fromDraft: String(cloneFrom) } : {}) }, "答える", (what) => `#${task.seq} に答えました${what}`);
    if (draft.trim()) await answer(draft.trim(), cloneFrom);
  };
  // 書いて答える選択肢(#707)にも、写真とファイルを添えられる(#1811)
  const sendWriteIn = async (option: string) => {
    if (busy || attach.blocked) return;
    const text = withWrittenText(option, draft);
    if (attach.any || attach.unsure) return sendAttached(`/api/questions/${t.openQuestionId}/answer`, { answer: text }, "送る", (what) => `#${task.seq} に答えました${what}`);
    await answer(text);
  };
  const sendReply = async () => {
    if (busy || attach.blocked) return;
    if (attach.any || attach.unsure) return sendAttached(`/api/tasks/${task.id}/comments`, { text: draft.trim() }, "返信", (what) => `#${task.seq} に返信しました${what}`);
    if (draft.trim()) done(await run(() => call(`/api/tasks/${task.id}/comments`, "POST", { text: draft.trim() }), `#${task.seq} に返信しました`));
  };
  // 報告への判断(#268)。完了にする・取り下げるは数秒だけ取り消せる。fromDraft はクローンの下書き(#1261)から選んだ時
  const fromDraftOf = (id: number | null | undefined) => (id ? { fromDraft: id } : {});
  const approve = (fromDraft?: number) =>
    run(
      () => call(`/api/review/${task.id}`, "POST", { action: "approve", ...fromDraftOf(fromDraft) }),
      `#${task.seq} を完了にしました`,
      () => call(`/api/review/${task.id}`, "POST", { action: "undo" })
    );
  // 自分で続ける(#279): AIの分の報告を受け取り、開いたまま自分の Todo にする。数秒だけ取り消せる
  const takeover = () =>
    run(
      () => call(`/api/review/${task.id}`, "POST", { action: "takeover" }),
      `#${task.seq} を自分の Todo に戻しました`,
      () => call(`/api/review/${task.id}`, "POST", { action: "undo" })
    );
  const withdraw = (fromDraft?: number) =>
    run(
      () => call(`/api/review/${task.id}`, "POST", { action: "withdraw", ...fromDraftOf(fromDraft) }),
      `#${task.seq} を取り下げました`,
      () => call(`/api/review/${task.id}`, "POST", { action: "undo" })
    );
  const reject = async (text = draft, fromDraft: number | null = cloneFrom) => {
    if (busy || attach.blocked) return;
    if (attach.any || attach.unsure) return sendAttached(`/api/review/${task.id}`, { action: "reject", reason: text.trim() }, "送る", (what) => `#${task.seq} を続けて依頼しました${what}。次のAIセッションに渡ります`);
    if (!text.trim()) return;
    done(
      await run(
        () => call(`/api/review/${task.id}`, "POST", { action: "reject", reason: text.trim(), ...fromDraftOf(fromDraft) }),
        `#${task.seq} を続けて依頼しました。次のAIセッションに渡ります`
      )
    );
  };
  // 報告の「決める事」を押して返す(#1625)。文はサーバーが報告の選択肢から作る
  const sendPicks = (s: DecisionSend) =>
    run(
      () => call(`/api/review/${task.id}`, "POST", { action: "reject", picks: s.picks, note: s.note, reportedAt: task.reportedAt }, s.leaving),
      `#${task.seq} に返しました: ${s.words}`
    );
  const lastReport = t.messages.filter((m) => m.kind === "report").pop();
  const setStatus = (status: "done" | "archived", ok: string) =>
    run(
      () => call(`/api/tasks/${task.id}`, "PATCH", { status }),
      ok,
      () => call(`/api/tasks/${task.id}`, "PATCH", { revert: true, from: status })
    );
  const askAgain = () => run(() => call(`/api/tasks/${task.id}`, "PATCH", { assigneeType: "ai", assigneeId: col.id }), `#${task.seq} を${col.label}にもう一度頼みました`);


  // 待っている物(#460)と「あとで」の物(#998)も、元の番の操作をそのまま出す
  const ph = t.phase === "waiting" || t.phase === "aside" ? (t.heldPhase ?? "ai") : t.phase;
  // 「あとで」にしまう(#998)。待つしかない物を、欄の下に1行でしまう。AI か人間が書くか、次の朝に戻る
  const putAside = () =>
    run(
      () => call(`/api/tasks/${task.id}/aside`, "POST", {}),
      `#${task.seq} を「あとで」にしまいました。AIが書くか、次の朝に戻ります`,
      () => call(`/api/tasks/${task.id}/aside`, "DELETE", {})
    );
  const takeBack = () => run(() => call(`/api/tasks/${task.id}/aside`, "DELETE", {}), `#${task.seq} を元の欄に戻しました`);
  // 待ちにする(#460)。手続きなどを待つ物は、待つ物を書いて「待っている」にたたむ
  const waitBtn = t.phase !== "waiting" && (
    <button type="button" className="btn small ghost" disabled={busy} title="待っている手続きを書き、「待っている」の欄にたたむ" onClick={() => settled() && setBox("wait")}>
      待ちにする
    </button>
  );
  const stopWaiting = () => run(() => call(`/api/tasks/${task.id}/wait`, "DELETE", {}), `#${task.seq} をあなたの番に戻しました`);
  const openQ = t.openQuestionId != null ? t.messages.find((m) => m.question?.id === t.openQuestionId) : undefined;
  const consult = task.tags.filter((tag) => KIND_TAGS.includes(tag));
  // AIの番・完了は、あなたの最後の発言の後のAIの発言だけを出す(無ければ最後の1件。人間の番だけを読み込ませる)
  const msgs = compact && !showAll ? compactMessages(t.messages, t.lastHumanAt) : t.messages;
  const hidden = t.messages.length - msgs.length;

  const replyBox = (label: string, what: string, placeholder: string, onSend: () => void, danger = false) => (
    <ReplyBox value={draft} onChange={setDraft} placeholder={placeholder} busy={busy} label={label} danger={danger} onSend={onSend} onCancel={closeBox} attach={attach} what={what} />
  );

  return (
    <article id={`ai-thread-${task.id}`} className={`ai-thread phase-${t.phase}${compact ? " compact" : ""}${unread ? " unread" : ""}${flash ? " flash" : ""}`}>
      <PurposeLine text={["ask", "review", "replied", "aside", "waiting"].includes(t.phase) ? t.purpose : null} />
      <button type="button" className="ai-thread-head" onClick={() => openTask(task.id, task)}>
        <span className="ai-thread-seq">#{task.seq}</span>
        <span className="ai-thread-title">{task.title}</span>
        {unread && <span className="ai-dot" role="img" aria-label="新着" />}
      </button>
      <div className="ai-thread-meta">
        <TodaySign task={task} day={day} label />
        <span className={`ai-turn turn-${t.phase}`}>{turnLabel(t)}</span>
        {t.counts && t.counts.total > 0 && <span className="ai-count">やり取り {t.counts.total}回</span>}
        {t.counts && t.counts.rejects > 0 && <span className="ai-count">続けて依頼 {t.counts.rejects}回</span>}
        {consult.map((tag) => (
          <span key={tag} className="ai-tag">
            #{tag}
          </span>
        ))}
        {/* 画面で答えづらい質問と報告は、印だけ付けて、声でまとめて話す(#1852) */}
        {(ph === "ask" || ph === "review") && <VoiceMark task={task} on={!!t.voice} onChanged={onDone} />}
        <time dateTime={t.lastAt}>{when(t.lastAt)}</time>
        {ASIDE_FROM.includes(t.phase) && (
          <button
            type="button"
            className="btn small ghost ai-aside-btn"
            disabled={busy}
            title="待つしかない時に、欄の下の「あとで」にしまいます。AIが書くか、次の朝に戻ります"
            onClick={() => settled() && void putAside()}
          >
            あとで
          </button>
        )}
      </div>
      {(t.earlier > 0 || hidden > 0) &&
        (compact && !showAll ? (
          <button type="button" className="ai-link" onClick={() => setShowAll(true)}>
            前のやりとり {hidden}件も見る
          </button>
        ) : (
          t.earlier > 0 && (
            <button type="button" className="ai-link" onClick={() => openTask(task.id, task)}>
              もっと前のやりとり {t.earlier}件は詳細で読む
            </button>
          )
        ))}
      {msgs.length > 0 && (
        <div className="ai-msgs">
          {msgs.map((m) => (
            <Message key={m.key} m={m} bySeq={bySeq} full={!compact && m === msgs[msgs.length - 1]} />
          ))}
        </div>
      )}

      {t.phase === "aside" && (
        <div className="ai-waiting ai-aside-note" role="note">
          <span>💤 「あとで」にしまっています。AIが書くか、{backAt(t.asideUntil)}に戻ります</span>
          <button type="button" className="btn small ghost" disabled={busy} onClick={() => settled() && void takeBack()}>
            戻す
          </button>
        </div>
      )}
      {t.phase === "waiting" && (
        <div className="ai-waiting" role="note">
          <span>⏳ {(t.waitingOn ?? []).map((n) => `#${n}`).join("・")} を待っています。終わると、あなたの番に戻ります</span>
          <button type="button" className="btn small ghost" disabled={busy} onClick={() => settled() && void stopWaiting()}>
            待つのをやめる
          </button>
        </div>
      )}
      {box === "wait" ? (
        <div className="ai-act">
          <WaitForm
            taskId={task.id}
            seq={task.seq}
            onDone={() => {
              closeBox();
              onDone();
            }}
            onCancel={closeBox}
          />
        </div>
      ) : ph === "ask" && openQ?.question ? (
        <div className="ai-act">
          {box === "answer" ? (
            replyBox("答える", "答え", "ほかの答えを書く", () => void sendAnswer())
          ) : pick && isWriteInOption(pick) ? (
            // 「〜を書いて答える」の選択肢は、書く欄を開く(#707)。書いた文は2行目から添える。書かずに送ることもできる
            <div className="ai-confirm ai-writein">
              <span>
                「<strong>{pick}</strong>」で答えます。中身を書いてください
              </span>
              <ReplyBox
                value={draft}
                onChange={setDraft}
                placeholder="ここに書く(書かずに送ることもできます)"
                name={`「${pick}」の中身`}
                busy={busy}
                label="送る"
                cancel="選び直す"
                ready
                onSend={() => void sendWriteIn(pick)}
                onCancel={closeBox}
                attach={attach}
                what="答え"
              />
            </div>
          ) : pick ? (
            // 選択肢は押し間違えると取り消せないので、選んでから送る
            <div className="ai-confirm">
              <span>
                「<strong>{pick}</strong>」で答えます
              </span>
              <span className="ai-reply-btns">
                <button type="button" className="btn small" onClick={() => setPick(null)}>
                  選び直す
                </button>
                <button type="button" className="btn small primary" disabled={busy} onClick={() => void answer(pick)}>
                  送る
                </button>
              </span>
            </div>
          ) : (
            <>
            {t.draft?.kind === "question" && (
              <CloneDraft
                draft={t.draft}
                busy={busy}
                onSend={() => settled() && void answer(t.draft!.answer ?? "", t.draft!.id)}
                onEdit={() => {
                  setDraft(draftEditText(t.draft!) ?? "");
                  setCloneFrom(t.draft!.id);
                  setBox("answer");
                }}
              />
            )}
            <HumanOnlyLine on={openQ.question.humanOnly} />
            <NextDayLine on={openQ.question.nextDay} />
            <AiPickLine pick={openQ.question.aiPick} reason={openQ.question.aiPickReason} />
            <div className="ai-options">
              {openQ.question.options.map((o) => (
                <button key={o} type="button" className="btn small" disabled={busy} onClick={() => setPick(o)}>
                  {o}
                  <AiPickMark on={!!openQ.question!.aiPickReason && openQ.question!.aiPick === o} />
                </button>
              ))}
              <button type="button" className="btn small ghost" onClick={() => setBox("answer")}>
                {openQ.question.options.length > 0 ? "ほかの答えを書く" : "答えを書く"}
              </button>
              {waitBtn}
            </div>
            </>
          )}
        </div>
      ) : ph === "review" || ph === "replied" ? (
        <div className="ai-act">
          {box === "reject" ? (
            replyBox("送る", "続けて頼むこと", "続けて頼むこと(次のAIセッションに全文が渡ります)", () => void reject(), true)
          ) : (
            // 報告の選択肢は同じ並びで出す(#268)。日課の次の回は完了にした時にできるので、日課にも「自分で続ける」を出す(#279・#459)
            <>
            <ReportTidy key={`tidy-${lastReport?.key}`} taskId={task.id} title={task.title} tidy={t.tidy ?? null} onChanged={onDone} />
            {lastReport?.decisions && <DecisionPicks key={lastReport.key} task={task} decisions={lastReport.decisions} draft={t.draft} busy={busy} onSend={sendPicks} onHeld={setPickHeld} />}
            {!pickHeld && (
            <>
            {t.draft?.kind === "report" && !t.draft.picks && (
              <CloneDraft
                draft={t.draft}
                busy={busy}
                onSend={() => {
                  if (!settled()) return;
                  const d = t.draft!;
                  if (d.action === "approve") void approve(d.id);
                  else if (d.action === "withdraw") void withdraw(d.id);
                  else if (d.action === "reject") void reject(d.rejectText ?? "", d.id);
                }}
                onEdit={
                  t.draft.action === "reject"
                    ? () => {
                        setDraft(draftEditText(t.draft!) ?? "");
                        setCloneFrom(t.draft!.id);
                        setBox("reject");
                      }
                    : undefined
                }
              />
            )}
            <div className="ai-options">
              <button type="button" className="btn small approve" disabled={busy} onClick={() => settled() && void approve()}>
                完了にする
              </button>
              <button type="button" className="btn small" disabled={busy} onClick={() => setBox("reject")}>
                続けて依頼する
              </button>
              <button type="button" className="btn small" disabled={busy} onClick={() => settled() && void takeover()}>
                自分で続ける
              </button>
              <button type="button" className="btn small ghost" disabled={busy} onClick={() => settled() && void withdraw()}>
                取り下げる
              </button>
              {waitBtn}
            </div>
            </>
            )}
            </>
          )}
        </div>
      ) : ph === "done" || ph === "yours" ? (
        <div className="ai-act">
          {box === "follow" ? (
            <AskBox
              col={col}
              followUp={task}
              onCancel={closeBox}
              onSent={() => {
                closeBox();
                onDone();
              }}
            />
          ) : (
            <div className="ai-options">
              <button type="button" className="btn small" onClick={() => setBox("follow")}>
                ＋ 続けて頼む
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="ai-act">
          {box === "reply" ? (
            replyBox("返信", "返信", `${col.label}に返信`, () => void sendReply())
          ) : box === "prep" ? (
            // 先に下調べを頼む(#458)。頼む AI を選べる(最初はこの列の AI)。このタスクは自分の担当に移り、予定日は残る
            <PrepForm
              taskId={task.id}
              defaultAi={col.id}
              movesToMe={task.assigneeType === "ai"}
              onDone={() => {
                closeBox();
                onDone();
              }}
              onCancel={closeBox}
            />
          ) : (
            <div className="ai-options">
              {ph === "released" && (
                <button type="button" className="btn small primary" disabled={busy} onClick={() => settled() && void askAgain()}>
                  もう一度頼む
                </button>
              )}
              {ph === "released" && waitBtn}
              {ph === "later" && task.assigneeType === "ai" && (
                <button
                  type="button"
                  className="btn small primary"
                  disabled={busy}
                  title="下調べだけを今すぐ AI に頼み、予定日は自分の作業日にする"
                  onClick={() => settled() && setBox("prep")}
                >
                  先に下調べを頼む
                </button>
              )}
              {t.canReply && (
                <button type="button" className="btn small" onClick={() => setBox("reply")}>
                  返信
                </button>
              )}
              {task.assigneeType === "ai" && (
                <>
                  <button type="button" className="btn small ghost" disabled={busy} onClick={() => settled() && void setStatus("done", `#${task.seq} を完了にしました`)}>
                    完了にする
                  </button>
                  <button type="button" className="btn small ghost" disabled={busy} onClick={() => settled() && void setStatus("archived", `#${task.seq} を取り下げました`)}>
                    取り下げる
                  </button>
                </>
              )}
            </div>
          )}
          {!t.canReply && task.assigneeType !== "ai" && <div className="ai-hint">人間の担当のため、ここへの返信はAIに届きません。詳細から書いてください</div>}
        </div>
      )}
    </article>
  );
}

function ReplyBox({
  value,
  onChange,
  placeholder,
  busy,
  label,
  danger,
  onSend,
  onCancel,
  attach,
  what,
  name = placeholder,
  cancel = "やめる",
  ready = false,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  /** 欄の名前(読み上げに使う)。無ければ、欄の中の薄い字 */
  name?: string;
  cancel?: string;
  /** 文も添えた物も無くても送れる(書いて答える選択肢を選んでいる時) */
  ready?: boolean;
  busy: boolean;
  label: string;
  danger?: boolean;
  onSend: () => void;
  onCancel: () => void;
  /** 添える写真とファイル(返信・続けて依頼する・ほかの答えを書く。#427・#430・#440・#1794) */
  attach: Attach;
  /** 何に添えるか(「返信」など) */
  what: string;
}) {
  return (
    <div className={`ai-reply${attach.dropping ? " dropping" : ""}`} {...attach.drop}>
      <AutoTextarea
        value={value}
        autoFocus
        onChange={(e) => onChange(e.target.value)}
        readOnly={attach.locked}
        onPaste={attach.paste}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            onSend();
          }
          if (e.key === "Escape" && !attach.mine) onCancel();
        }}
        placeholder={placeholder}
        aria-label={name}
        minHeight={64}
      />
      <AttachList attach={attach} after="終わると、やりとりに出ます" />
      <div className="ai-reply-btns">
        <AttachButtons attach={attach} what={what} />
        <button type="button" className="btn small" onClick={onCancel} disabled={attach.mine}>
          {cancel}
        </button>
        <button type="button" className={`btn small ${danger ? "danger" : "primary"}`} disabled={(!ready && !value.trim() && !attach.any) || busy || attach.blocked} onClick={onSend}>
          {busy ? sendingLabel(attach.sending) : label}
        </button>
      </div>
    </div>
  );
}

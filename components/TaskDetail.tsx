"use client";

import { isWaitingOn } from "@/lib/place";
import { tasklessError } from "@/lib/taskless";
import { isReportPending } from "@/lib/transitions";
import AsideControl from "./AsideControl";
import ResumeNote from "./ResumeNote";
import { continuesReport, isSentComment } from "./continueReport";
import { memoLine, picksTo, sendCase, sendLine, type SendInfo } from "@/lib/sendRules";
import { AI_EFFORTS, AI_MODEL_LABELS, AI_MODELS } from "@/lib/aiRun";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { isWriteInOption, pickAnswerTarget, withWrittenText } from "@/lib/answerTarget";
import AutoTextarea from "./AutoTextarea";
import CommentBody, { newRefSeen, refNodes } from "./CommentBody";
import MdToolbar from "./MdToolbar";
import QuestionHint, { type QuestionHintData } from "./QuestionHint";
import { AiPickLine, AiPickMark } from "./AiPick";
import { HumanOnlyLine } from "./HumanOnly";
import CloneDraft, { draftEditText, type CloneDraftData } from "./CloneDraft";
import DecisionPicks, { DecidedLine, PurposeLine, type DecisionSend } from "./DecisionPicks";
import AskSheet from "./AskSheet";
import ReplyDock, { DockRootContext, useAskPlace } from "./ReplyDock";
import { setSending, useSending } from "./sendingNow";
import { useDraft } from "./useDraft";
import { readDecided, readDecisions, stripLegend, type Decision } from "@/lib/reportDecisions";
import type { PathLink } from "@/lib/pathRules";
import type { TidyView } from "@/lib/topicRules";
import { guardLastTap } from "./tapGuard";
import ReportTidy from "./ReportTidy";
import { PathLinks } from "./PathPage";
import { askDraftReason } from "./DraftReason";
import ExternalLink from "./ExternalLink";
import CopyButton, { copyText } from "./CopyButton";
import StepText from "./StepText";
import { consultText } from "./consultText";
import { PinIcon, togglePin } from "./PinList";
import { TodayFlag, TodayStatusLine } from "./TodayMark";
import { isTodayOn, todayKey, todayNoteOf } from "@/lib/todayMarkRules";
import { PhotoButton, PhotoThumbs, pastePhotos, postPhotos, usePhotoPicks } from "./PhotoPicks";
import { STEPS_LABEL, stepsPlain } from "@/lib/stepRules";
import DepsSection, { type TaskDeps } from "./DepsSection";
import WorkHead, { enterWork } from "./WorkHead";
import WorkSteps from "./WorkSteps";
import PhotoSection from "./PhotoSection";
import { clipboardFiles } from "./clipboardImages";
import { UploadRefused } from "./uploadFile";
import { CommentFiles, FileButton, FilePickList, filesOf, type TaskFile } from "./TaskFiles";
import { withoutFileNote } from "@/lib/fileRules";
import { splitImages, useFilePicks } from "./useFilePicks";
import { aiOptionLabel, useAiSessions } from "./useAiSessions";
import { canTakeBack, movesToTodo } from "./handOver";
import { conflictNote, mergeForm } from "./formMerge";
import { REFRESH_EVENT } from "./QuickAdd";
import PrepForm from "./PrepForm";
import EstimateHintChip from "./EstimateHint";
import StatusPicker from "./StatusPicker";
import RecurPicker from "./RecurPicker";
import { formatLink, parseLink } from "@/lib/linkLabel";
import { spanBlocked } from "@/lib/span";
import { usePolling } from "./usePolling";
import {
  applyQueued,
  enqueuePatch,
  fetchWithTimeout,
  getJson,
  flushQueue,
  hasQueued,
  jaError,
  openTask,
  patchTask,
  QUEUE_DROPPED_EVENT,
  QUEUE_EVENT,
  readQueue,
  showToast,
} from "./taskActions";
import { actorInfo, describeRelease, describeUpdate, PRIORITY_LABELS, PRIORITY_NONE_LABEL, rememberAiAliases, STATUS_LABELS, type ApiActivity, type ApiTask } from "./types";
import { todayLocal } from "./dates";
import { echoedReportIds } from "@/lib/reportEcho";
import TaskItemLink from "./TaskItemLink";
import { useSecretaryName } from "./secretaryName";
import { askAboutTask } from "./chatOpen";
import { hideAttachmentHint } from "@/lib/attachmentNoteText";
import { askedOf, withoutQuote, type AskedFull } from "@/lib/questionQuote";

const ACTION_LABELS: Record<string, string> = {
  create: "作成",
  update: "更新",
  status_change: "ステータス変更",
  delete: "削除",
  comment: "コメント",
  review: "報告への判断",
  claim: "着手宣言",
  release: "自動の戻し",
  unclaim: "占有を外した",
  reference: "型",
};

function describeActivity(item: ApiActivity): string {
  let detail: Record<string, unknown> = {};
  try {
    detail = item.detail ? (JSON.parse(item.detail) as Record<string, unknown>) : {};
  } catch {
    return "";
  }
  if (item.action === "comment") return stripLegend(String(detail.text ?? ""));
  if (item.action === "status_change") {
    return `${STATUS_LABELS[String(detail.from)] ?? detail.from} → ${
      STATUS_LABELS[String(detail.to)] ?? detail.to
    }`;
  }
  if (item.action === "update") return describeUpdate(detail);
  if (item.action === "review") {
    if (detail.result === "approve") return "完了にした";
    if (detail.result === "reject")
      return `続けて依頼${detail.reason ? `: ${stripLegend(hideAttachmentHint(String(detail.reason)))}` : ""}`;
    if (detail.result === "withdraw") return "取り下げた";
    if (detail.result === "auto") return "自動で完了";
    if (detail.result === "undo") return detail.of === "withdraw" ? "取り下げを取り消した" : "完了を取り消した";
  }
  if (item.action === "release") return describeRelease(detail);
  if (item.action === "deps" || item.action === "reference") return String(detail.text ?? "");
  return "";
}

/** 「たった今 / n分前 / n時間前 / 昨日 / M/D HH:mm」の相対表示 */
function relativeTime(iso: string): string {
  const d = new Date(iso);
  const diff = Date.now() - d.getTime();
  const min = Math.floor(diff / 60000);
  if (min < 1) return "たった今";
  if (min < 60) return `${min}分前`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours}時間前`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "昨日";
  if (days < 7) return `${days}日前`;
  return d.toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** 答えた質問の全文(#1785)。答えのコメントには頭だけが残るので、押すと、そこが全文と選べた物に替わる */
function AskedComment({ text, q }: { text: string; q: AskedFull }) {
  const [open, setOpen] = useState(false);
  const picked = q.answer.split("\n")[0].trim();
  return (
    <>
      <CommentBody text={open ? withoutQuote(text, q) : text} />
      <button type="button" className="asked-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {open ? "▾ 質問をたたむ" : "▸ 質問の全文を読む"}
      </button>
      {open && (
        <div className="asked-full">
          <CommentBody text={q.text} />
          {q.options.length > 0 && (
            <>
              <p className="asked-full-label">選べた物</p>
              <ul>
                {q.options.map((o) => (
                  <li key={o} className={o.trim() === picked ? "picked" : undefined}>
                    {o}
                    {o.trim() === picked && <span>(選んだ答え)</span>}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </>
  );
}

function commentText(item: ApiActivity): string {
  try {
    const detail = item.detail ? (JSON.parse(item.detail) as Record<string, unknown>) : {};
    // 押して返した物(#1625)の「記号の意味」は、AI のための文なので出さない
    return stripLegend(String(detail.text ?? ""));
  } catch {
    return "";
  }
}

/** コメント欄に出す物か。自分用の覚え書き(#1792)は、コメントとは別の種類の記録で残る */
const isSpoken = (a: { action: string }): boolean => a.action === "comment" || a.action === "memo";

/** コメントの種類(読みました・報告・答えなど)。ふつうのコメントは null */
function commentKind(item: ApiActivity): string | null {
  try {
    const kind = (JSON.parse(item.detail ?? "{}") as { kind?: unknown }).kind;
    return typeof kind === "string" ? kind : null;
  } catch {
    return null;
  }
}

/** 担当でない AI あてに送った物の、送り先(#1777・#1792)。担当の AI あての物と、覚え書きは null */
function commentTo(item: ApiActivity): string | null {
  try {
    const to = (JSON.parse(item.detail ?? "{}") as { to?: unknown }).to;
    return typeof to === "string" && to ? to : null;
  } catch {
    return null;
  }
}

/** 担当の選択肢の「ほかのAIを入力…」 */
const OTHER_AI = "__other_ai__";

/** 担当の選択肢の「呼び名を付ける…」 */
const RENAME_AI = "__rename_ai__";

/** 開いている詳細を読み直す間隔(#1023) */
const DETAIL_POLL_MS = 15_000;
/** PDF(10MB まで)を電波の弱い所から送る時は、写真(60秒)より長く待つ */
const FILE_TIMEOUT_MS = 180_000;

/** 選択肢に出すAI。今の担当が一覧に無くても(新しいセッションなど)選択中として出す */
function aiChoices(sessions: string[], current: string): string[] {
  return current && !sessions.includes(current) ? [current, ...sessions] : sessions;
}

function formFrom(t: ApiTask) {
  return {
    title: t.title,
    description: t.description ?? "",
    status: t.status,
    dueDate: t.dueDate ?? "",
    scheduledDate: t.scheduledDate ?? "",
    project: t.project ?? "",
    tags: t.tags.join(", "),
    estimateMin: t.estimateMin?.toString() ?? "",
    assigneeType: t.assigneeType,
    assigneeId: t.assigneeId ?? "",
    priority: t.priority?.toString() ?? "",
    acceptance: t.acceptance ?? "",
    waitingFor: t.waitingFor ?? "",
    links: t.links.join("\n"),
    recur: t.recur ?? "",
    // 期間の印(#737)。フォームは文字で持つ("1" か "")
    span: t.span ? "1" : "",
    // AI のモデルと effort(#1061)。空は「指定なし」
    aiModel: t.aiModel ?? "",
    aiEffort: t.aiEffort ?? "",
    // 時間枠は時刻だけを入力させる。日付は置いてある日(無ければ予定日・締切・今日)に合わせる
    blockDate: t.timeBlockStart?.slice(0, 10) ?? "",
    blockStart: t.timeBlockStart?.slice(11, 16) ?? "",
    blockEnd: t.timeBlockEnd?.slice(11, 16) ?? "",
  };
}

/**
 * 時間枠を置く日。予定日(やる日)を先に見る(台帳は時間枠の日と予定日をそろえる。
 * 予定日を変えた同じ保存で、時間枠だけ元の日に残らないように)
 */
function blockDay(f: { blockDate: string; scheduledDate: string; dueDate: string }): string {
  return f.scheduledDate || f.blockDate || f.dueDate || todayLocal();
}

const BLOCK_DOW = ["日", "月", "火", "水", "木", "金", "土"];
/** 「10/9(金)」 */
function blockDayLabel(date: string): string {
  const d = new Date(`${date}T00:00:00`);
  return `${d.getMonth() + 1}/${d.getDate()}(${BLOCK_DOW[d.getDay()]})`;
}

/** 時間枠の入力(時刻だけ)を、保存する日時に直す。終わりが空か開始より前なら見積り(無ければ1時間)で埋める */
function blockPayload(f: { blockDate: string; blockStart: string; blockEnd: string; scheduledDate: string; dueDate: string; estimateMin: string }) {
  if (!f.blockStart) return { timeBlockStart: "", timeBlockEnd: "" };
  const day = blockDay(f);
  const toMin = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
  const at = (min: number) => `${day}T${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}:00`;
  const start = toMin(f.blockStart);
  const end = f.blockEnd && toMin(f.blockEnd) > start ? toMin(f.blockEnd) : start + (Number(f.estimateMin) > 0 ? Number(f.estimateMin) : 60);
  return { timeBlockStart: at(start), timeBlockEnd: at(Math.min(end, 24 * 60)) };
}

const EMPTY_FORM = {
  title: "",
  description: "",
  // 人間が作る物は Todo から始める(#1484)
  status: "todo",
  dueDate: "",
  scheduledDate: "",
  project: "",
  tags: "",
  estimateMin: "",
  assigneeType: "human",
  assigneeId: "",
  priority: "",
  acceptance: "",
  waitingFor: "",
  links: "",
  recur: "",
  span: "",
  aiModel: "",
  aiEffort: "",
  blockDate: "",
  blockStart: "",
  blockEnd: "",
};

/** 下調べの子タスクと最新の報告(GET /api/tasks/:id の prep。#458) */
interface PrepItem {
  id: string;
  seq: number | null;
  status: string;
  report: string | null;
  at: string | null;
}

const CLOSED_PREP = ["done", "archived"];

/** 準備の報告を、窓の上では短く出す(全文は下の「下調べ」に出る) */
const WISH_REPORT_MAX = 600;

/**
 * 今日やりたい事と、今日の準備(#1478)。今日の旗が付き、一言がある時だけ出す。
 * 準備は下調べ(#458)の子タスク。開いている物、無ければいちばん新しい物を出す
 */
function TodayWishBox({ task, prep, onStatus }: { task: ApiTask; prep: PrepItem[]; onStatus: (t: ApiTask) => void }) {
  const day = todayKey();
  const note = todayNoteOf(task, day);
  // 今日の現況(#1531)。今日やりたい事が無くても、今日やるのタスクなら1行(か「＋ 現況」)を出す
  if (!note) {
    if (!isTodayOn(task, day)) return null;
    return (
      <div className="today-status-solo">
        <TodayStatusLine task={task} day={day} onSaved={onStatus} />
      </div>
    );
  }
  const p = prep.find((x) => !CLOSED_PREP.includes(x.status)) ?? prep[prep.length - 1] ?? null;
  const state = !p ? null : p.report ? (CLOSED_PREP.includes(p.status) ? "受け取った" : "準備できた") : CLOSED_PREP.includes(p.status) ? "報告なしで閉じた" : "AIが準備中";
  const body = p?.report?.replace(/^✅ 完了報告\n/, "") ?? "";
  return (
    <section className="today-wish-box" aria-label="今日やりたい事">
      <p className="today-wish">今日やりたい事: {note}</p>
      <TodayStatusLine task={task} day={day} onSaved={onStatus} />
      {p && (
        <p className="today-prep">
          準備: {state}{" "}
          <button type="button" className="link-btn" onClick={() => openTask(p.id)}>
            #{p.seq} 開く
          </button>
        </p>
      )}
      {body && (
        <div className="prep-report">
          <CommentBody text={body.length > WISH_REPORT_MAX ? `${body.slice(0, WISH_REPORT_MAX)}…` : body} />
        </div>
      )}
    </section>
  );
}

/**
 * 先に下調べを頼めるか。終わっていないタスクなら、日付が無くても頼める(#790)。開いている下調べがあれば重ねて頼まない。
 * 前は、予定日か締切が先の物だけに出していた。人間は「下調べの機能って常に出てるわけじゃないの?」と書き、いつも出す案を選んだ
 */
function canAskPrep(task: ApiTask, prep: PrepItem[]): boolean {
  if (CLOSED_PREP.includes(task.status)) return false;
  return !prep.some((p) => !CLOSED_PREP.includes(p.status));
}

export default function TaskDetail({
  id,
  initial,
  onClose,
  work = false,
  onTaskChange,
  answerFirst = false,
}: {
  id: string;
  initial?: ApiTask;
  onClose?: () => void;
  /** 開いているタスクが替わった・読み直した時に知らせる(窓を閉じる時に、しおりを聞くかを決める。#1122 の B) */
  onTaskChange?: (task: ApiTask | null) => void;
  /** 作業モード(#743)。手順・説明・コメントを上に、設定は下にたたむ(app/work) */
  work?: boolean;
  /** スマホの窓で、報告と質問の全文を開いた形で始める(前へ/次へで続けて片付けている時。#1758) */
  answerFirst?: boolean;
}) {
  const router = useRouter();
  // 秘書の書き込みとつつきは、秘書の呼び名で出す(#1371)
  const secretary = useSecretaryName();
  // 一覧から渡されたデータで即描画し、履歴だけ後から取得する(モーダルの体感速度対策)
  const [task, setTask] = useState<ApiTask | null>(initial ?? null);
  const taskRef = useRef(task);
  taskRef.current = task;
  const onTaskChangeRef = useRef(onTaskChange);
  onTaskChangeRef.current = onTaskChange;
  useEffect(() => {
    onTaskChangeRef.current?.(task);
  }, [task]);
  const [activity, setActivity] = useState<ApiActivity[] | null>(null);
  // 「AI に送る」の送り先の初めの値と、返事待ちの印(#1792)。サーバーが決める
  const [send, setSend] = useState<SendInfo | null>(null);
  // 添えたファイルの、名前・種類・大きさ(#1794)
  const [files, setFiles] = useState<TaskFile[]>([]);
  // 書いた文を、AI に送るか、自分用の覚え書きにするか。送るたびに「AI に送る」へ戻す(覚え書きのまま忘れて、AI に届かないのを防ぐ)
  const [sendMode, setSendMode] = useState<"ai" | "memo">("ai");
  // 送る前に選び直した送り先。送ったら、初めの値に戻す(続けて書く時は、サーバーが前の送り先を覚えている)
  const [toPick, setToPick] = useState<string | null>(null);
  // 答えた長い質問の全文(#1785)
  const [asked, setAsked] = useState<AskedFull[]>([]);
  // 何のためのタスクか(#1625)の1行。報告と質問の上に出す
  const [purpose, setPurpose] = useState<string | null>(null);
  // 選ぶ前の報告に付いた、題名の案と、合流した元のタスク(#1743)
  const [tidy, setTidy] = useState<TidyView | null>(null);
  // なぜ今これをやっているかの話(#1757)
  const [paths, setPaths] = useState<PathLink[]>([]);
  // コメント欄に出す物。報告と同じ文の、AIの先のコメントは外す(同じ答えが2通並んでいた。#270)
  const comments = useMemo(() => {
    if (!activity) return null;
    const list = activity.filter(isSpoken);
    const echoed = echoedReportIds(list);
    return list.filter((a) => !echoed.has(a.id));
  }, [activity]);
  const [children, setChildren] = useState<ApiTask[]>([]);
  const [deps, setDeps] = useState<TaskDeps>({ prerequisites: [], dependents: [] });
  const [subtaskTitle, setSubtaskTitle] = useState("");
  const [newLink, setNewLink] = useState("");
  // 関連資料の説明(#480)。足す時の説明と、付け直している行の番号・下書き
  const [newLinkLabel, setNewLinkLabel] = useState("");
  const [labeling, setLabeling] = useState<{ index: number; text: string } | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [comment, setCommentRaw] = useState("");
  // 書く欄の書式ボタン(#806 の D)。コメントの欄では、いつも出す。
  // 書いた時だけ出すと、送って消えた時に下のボタンが上へずれ、「コメント」の二度押しが「渡す」に当たった(#632 の形)
  const commentRef = useRef<HTMLTextAreaElement>(null);
  const [commentPreview, setCommentPreview] = useState(false);
  const descRef = useRef<HTMLTextAreaElement>(null);
  // コメントの下書きは端末に退避する(閉じる・別アプリからのコピーで PWA が再読込される、で消えないように)
  const draftKey = `todo:draft:comment:${id}`;
  const setComment = (text: string) => {
    setCommentRaw(text);
    try {
      if (text) localStorage.setItem(draftKey, text);
      else localStorage.removeItem(draftKey);
    } catch {
      // 保存できない環境では退避しない
    }
  };
  useEffect(() => {
    try {
      setCommentRaw(localStorage.getItem(draftKey) ?? "");
    } catch {
      setCommentRaw("");
    }
  }, [draftKey]);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error" | "queued">("idle");
  const [answeredElsewhere, setAnsweredElsewhere] = useState(false);
  // 詳細のチップで判断待ちを抜けた(自分で取り下げた)。質問カードが消えても「別の所で回答」とは言わない
  const withdrawingRef = useRef(false);
  // 一覧で操作して送信待ちに残っている変更(詳細の欄はサーバーの値なので、一覧と食い違って見えないように知らせる)
  const [pendingMove, setPendingMove] = useState<string | null>(null);
  useEffect(() => {
    const update = () => {
      // 取り消しの印が付いた物・自分の保存(保存状態の表示に任せる)・送っている最中の物は出さない
      // (取り消した完了や、送信中の自分の保存まで「送信待ちの変更があります」と出ていた)
      const moves = readQueue()
        .filter(
          (q) =>
            q.id === id &&
            typeof q.patch.status === "string" &&
            !q.undo &&
            !q.label?.endsWith("の編集") &&
            !(q.sending && !q.maybeSent)
        )
        .map((q) => STATUS_LABELS[q.patch.status as string] ?? String(q.patch.status));
      setPendingMove(moves.length ? moves[moves.length - 1] : null);
    };
    update();
    window.addEventListener(QUEUE_EVENT, update);
    return () => window.removeEventListener(QUEUE_EVENT, update);
  }, [id]);
  useEffect(() => {
    if (!answeredElsewhere) return;
    const timer = setTimeout(() => setAnsweredElsewhere(false), 10_000);
    return () => clearTimeout(timer);
  }, [answeredElsewhere]);
  // 送信待ちが送れたら「送信待ち」の表示を消す(送った後も橙のまま残っていた)。
  // 送れずに捨てられた時は「保存できませんでした」にする(列から消えただけで「保存済み」に見えていた)
  const droppedRef = useRef(false);
  const [saveError, setSaveError] = useState("");
  useEffect(() => {
    const onDropped = (e: Event) => {
      const d = (e as CustomEvent<{ id: string; error: string; label?: string; remote?: boolean }>).detail;
      if (d?.id !== id) return;
      // 詳細の保存状態は、詳細の編集の物だけで決める。一覧の移動・完了が捨てられた時は別に知らせる
      // (何も編集していない詳細に「保存できませんでした」と出て、編集が消えたと誤解させた)。
      // このタブで捨てた物は列のトーストが既に知らせている
      // 詳細の編集だけをここで受け持つ(閉じた後なら、列の側が知らせる)。
      // ラベルの無い操作も詳細の物ではない(何も編集していない詳細に「保存できませんでした」が出た)
      if (d.label?.endsWith("の編集")) e.preventDefault();
      if (!d.label?.endsWith("の編集")) {
        if (d.remote) showToast({ id: "dropped", text: `別のタブで押した${d.label ?? "更新"}を送れませんでした: ${jaError(d.error)}`, tone: "error" });
        return;
      }
      droppedRef.current = true;
      setSaveError(d.error);
      setSaveState("error");
    };
    window.addEventListener(QUEUE_DROPPED_EVENT, onDropped);
    return () => window.removeEventListener(QUEUE_DROPPED_EVENT, onDropped);
  }, [id]);
  useEffect(() => {
    if (saveState !== "queued") return;
    droppedRef.current = false;
    const onQueue = () => {
      if (droppedRef.current) return;
      if (!readQueue().some((q) => q.id === id)) setSaveState("saved");
    };
    window.addEventListener(QUEUE_EVENT, onQueue);
    return () => window.removeEventListener(QUEUE_EVENT, onQueue);
  }, [saveState, id]);
  const lastSavedRef = useRef<string | null>(null);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [form, setForm] = useState(initial ? formFrom(initial) : EMPTY_FORM);
  // 前にサーバーから受け取った欄の値(#1023)。読み直した時に、書きかけの欄と、別の所で変わった欄を見分ける
  const baseFormRef = useRef<ReturnType<typeof formFrom> | null>(initial ? formFrom(initial) : null);
  // 前に読んだ中身。見張りの読み直しで、何も変わっていなければ描き直さない(#1023)
  const lastDataRef = useRef<string | null>(null);
  // 押せない「期間にする」を押した時に、何を入れれば選べるかを出す(#789)
  const [spanHint, setSpanHint] = useState(false);
  // 日付を変えたら出し直す(言葉が変わるか、押せるようになる)
  useEffect(() => setSpanHint(false), [form.scheduledDate, form.dueDate]);
  // 担当の付け替えは、確かめてから残す(#384)。確かめる前の選び先
  const [assigneeAsk, setAssigneeAsk] = useState<{ type: "human" | "ai"; id: string } | null>(null);
  const { sessions: aiSessions, others: otherAiSessions, reload: reloadAiSessions } = useAiSessions();
  // 閉じた後に押された「取り消す」は、欄ではなく台帳へ直接送る
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // 作業モード(#743)の設定の欄(状態・日付・関連資料・サブタスク)。はじめは、たたむ
  const [settingsOpen, setSettingsOpen] = useState(false);
  // 詳細セクションは値が入っている場合に開いた状態で始める
  const [moreOpen, setMoreOpen] = useState(
    !!(initial && (initial.project || initial.tags.length || initial.estimateMin || initial.acceptance || initial.waitingFor))
  );
  // ユーザーが編集を始めたらサーバー値でフォームを上書きしない
  const dirty = useRef(false);
  // ユーザーが実際に触ったフィールドだけをPATCHする。
  // 全フィールド送信だと、古いリストキャッシュで初期化されたフォーム値
  // (例: 変更済みのassigneeType)を黙って書き戻す事故が起きる
  const touchedRef = useRef<Set<keyof ReturnType<typeof formFrom>>>(new Set());
  // 人間が状態の欄で「Done」を選んだ印(#1370)。保存できたら窓を閉じる。
  // 頼み直しの取り消しなどで、アプリが完了へ戻した時は閉じない(状態を変えるたびに外す)
  const doneByHandRef = useRef(false);
  // 説明欄: 表示はリッチレンダリング、クリックで編集モード
  const [editingDesc, setEditingDesc] = useState(false);
  // 受け入れ条件も、書いていない時は書式つきで読む(#806)
  const [editingAcc, setEditingAcc] = useState(false);
  // コメント・履歴の表示件数(大量でもDOMを溢れさせない)
  const [commentLimit, setCommentLimit] = useState(30);
  const [historyLimit, setHistoryLimit] = useState(50);

  const [loadFailed, setLoadFailed] = useState(false);
  // 詳細ページで「Archive する」と答えて片付いた(ページでは遷移せずに知らせる)
  // 未回答の質問(コメント欄の回答先の見通しに使う)。台帳と同じ順で決める: 片付けの語 → 選択肢が1つの質問と一致 → 最も古い質問
  const [openQs, setOpenQs] = useState<OpenQuestion[]>([]);
  // 報告と質問の全文を出す所(#1758)。PC は右の欄、スマホの窓は下からせり上がる面、窓でない所は流れの中
  const askPlace = useAskPlace();
  const [sideDock, setSideDock] = useState<HTMLElement | null>(null);
  // PC で答え待ちの物がある間、コメントを書く欄は1行に畳んでおく(全文を読む所を残す)。押して書き始めると、いつもの形に開く
  const [writing, setWriting] = useState(false);
  const askRef = useRef<HTMLDivElement>(null);
  // コメント欄で答えた質問(質問カードをすぐ読み直す)
  const [commentAnswered, setCommentAnswered] = useState<{ id: number; n: number } | null>(null);
  // 台帳と同じ関数で決める(画面だけ別の判定にすると、予告と実際の回答先が食い違った)。空欄の時は出さない
  const commentTarget = openQs.length >= 2 && comment.trim() ? pickAnswerTarget(openQs, comment) ?? null : null;
  // 一緒に取り下げた質問の数も持つ(ページでは件数が出ず、モーダルと違っていた)
  const [archivedHere, setArchivedHere] = useState<{ others: number } | null>(null);
  // 「Archive する」と答えて片付いた時。モーダル・行展開は閉じて知らせる。
  // ページは遷移するとトーストが消えるので、その場に知らせを残す
  // 状態が Archive から外れたら帯の記録も消す(手で Archive し直すと、古い件数のまま再び出た)
  useEffect(() => {
    if (archivedHere && task && task.status !== "archived") setArchivedHere(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task?.status]);
  const handleArchived = (others: number) => {
    if (onClose) {
      showToast({
        text: `タスクを Archive しました(Archived の一覧で見られます)${others ? `。他の質問 ${others}件も取り下げました` : ""}`,
      });
      onClose();
    } else {
      setArchivedHere({ others });
      // ページの上端の帯は、コメント欄から送ると画面の外になる。トーストでも知らせる
      showToast({ text: `タスクを Archive しました${others ? `。他の質問 ${others}件も取り下げました` : ""}` });
      void load(true);
    }
  };
  const load = useCallback(
    async (refreshForm: boolean, opts: { poll?: boolean } = {}) => {
      let res: Response;
      try {
        res = await fetch(`/api/tasks/${id}`);
      } catch {
        // 圏外: 一覧の保存済みの結果に同じタスクがあれば先に描く。つながったら読み直す
        setLoadFailed(true);
        setTask((cur) => cur ?? cachedTask(id));
        // 送信待ちの編集も重ねる(圏外で開き直すと、編集前の値に見えた)
        if (!dirty.current && hasQueued(id)) {
          const cached = taskRef.current ?? cachedTask(id);
          if (cached) setForm(formFrom(withQueued(cached, id)));
          setSaveState("queued");
        }
        return;
      }
      setLoadFailed(false);
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      if (res.status === 404) {
        setNotFound(true);
        return;
      }
      const data = await res.json();
      const sig = JSON.stringify(data);
      if (opts.poll && sig === lastDataRef.current) return;
      lastDataRef.current = sig;
      const t: ApiTask = data.task;
      setTask(t);
      setActivity(data.activity);
      setChildren(data.children ?? []);
      setPrep(data.prep ?? []);
      setPurpose(data.purposeLine ?? null);
      setSend(data.send ?? null);
      setFiles(data.files ?? []);
      setAsked(data.asked ?? []);
      setTidy(data.tidy ?? null);
      setPaths(data.paths ?? []);
      if (data.deps) setDeps(data.deps);
      // initial(一覧のキャッシュ)が古い可能性があるため、未編集ならサーバー値で更新する。
      // 送信待ちの編集が残っていれば、その値を重ねる(開き直すと古い値が出て、編集が消えたように見えた)
      const theirs = formFrom(withQueued(t, id));
      if (refreshForm || !dirty.current) {
        setForm(theirs);
        touchedRef.current.clear();
      } else if (baseFormRef.current) {
        // 欄を触った後も、書きかけでない欄は、別の所(AI・ほかの端末)で変わった値にする。書きかけは残す(#1023)
        const m = mergeForm(baseFormRef.current, formRef.current, theirs);
        if (m.taken.length > 0) {
          // 入れた欄は、触った印を外す(自動保存が、同じ値を送り返さないように)
          for (const k of m.taken) touchedRef.current.delete(k);
          setForm(m.form);
        }
        if (m.conflicts.length > 0) showToast({ id: `merge-${id}`, text: conflictNote(m.conflicts as string[]) });
      }
      baseFormRef.current = theirs;
    },
    [id, router]
  );

  useEffect(() => {
    // initial がある場合はフォームを上書きせず履歴のみ取得する
    load(!initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);
  // 圏外で読めなかった時は、つながった時・画面に戻った時に読み直す
  useEffect(() => {
    if (!loadFailed) return;
    const retry = () => void load(!dirty.current);
    window.addEventListener("online", retry);
    document.addEventListener("visibilitychange", retry);
    return () => {
      window.removeEventListener("online", retry);
      document.removeEventListener("visibilitychange", retry);
    };
  }, [loadFailed, load]);
  // 送信待ちが動いたらサブタスクの重ねを描き直し、送れたら読み直す(送れた後も次の取得まで未完了に見えた)
  const [, setQueueTick] = useState(0);
  useEffect(() => {
    const onQueue = () => setQueueTick((v) => v + 1);
    const onRefresh = () => void load(false);
    window.addEventListener(QUEUE_EVENT, onQueue);
    window.addEventListener(REFRESH_EVENT, onRefresh);
    return () => {
      window.removeEventListener(QUEUE_EVENT, onQueue);
      window.removeEventListener(REFRESH_EVENT, onRefresh);
    };
  }, [load]);
  // 開いている間も、別の所(AI・ほかの端末)での変更を読み直す(#1023)。
  // 前は、開いた時と、この端末で操作した時しか読まず、AI のコメントや状態の変化が、開き直すまで出なかった。
  // 見えている時だけ15秒ごとに読み、画面に戻った時はすぐ読む。送信待ち・保存中は読まない(送った値を古い値で戻さない)
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState !== "visible" || (typeof navigator !== "undefined" && !navigator.onLine)) return;
      if (hasQueued(id)) return;
      void load(false, { poll: true });
    };
    const timer = setInterval(tick, DETAIL_POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") tick();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", tick);
    };
  }, [id, load]);
  // 保存済みの一覧から読めた時は、フォームにも入れる(何も無い欄で上書き保存しないように)
  useEffect(() => {
    if (task && !dirty.current && form === EMPTY_FORM) setForm(formFrom(task));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task]);

  // 自動保存: 編集が止まって0.7秒後に「触ったフィールドだけ」をPATCHする(保存ボタンなし)
  const buildPayload = (f: typeof form) => {
    const full: Record<string, unknown> = {
      title: f.title,
      description: f.description,
      status: f.status,
      dueDate: f.dueDate,
      scheduledDate: f.scheduledDate,
      project: f.project,
      tags: f.tags
        .split(",")
        .map((t) => t.trim().replace(/^#/, ""))
        .filter(Boolean),
      estimateMin: f.estimateMin ? Number(f.estimateMin) : null,
      assigneeType: f.assigneeType,
      assigneeId: f.assigneeId,
      priority: f.priority === "" ? null : Number(f.priority),
      acceptance: f.acceptance,
      waitingFor: f.waitingFor,
      links: f.links
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean),
      recur: f.recur,
      span: f.span === "1",
      aiModel: f.aiModel,
      aiEffort: f.aiEffort,
    };
    // キー順を固定してlastSavedRefとの文字列比較を安定させる
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(full)) {
      if (touchedRef.current.has(key as keyof typeof f)) out[key] = full[key];
    }
    if (touchedRef.current.has("blockStart") || touchedRef.current.has("blockEnd")) Object.assign(out, blockPayload(f));
    return JSON.stringify(out);
  };

  /**
   * 保存本体。失敗(オフライン等)しても編集を失わない:
   * エラー表示 + 5秒ごとの自動再試行 + localStorageへの退避
   */
  /**
   * 完了を保存できた後に、窓を閉じて知らせる(#1370)。一覧の ○ で完了した時と同じく、数秒は取り消せる。
   * 判断待ちから完了した時は、未回答の質問を取り下げて戻せないので、取り消しを出さない(一覧の完了と同じ)
   */
  const closeDone = (from: string | undefined) => {
    doneByHandRef.current = false;
    const t = taskRef.current;
    const title = formRef.current.title || t?.title || "";
    const name = title.length > 18 ? `${title.slice(0, 18)}…` : title;
    const seq = t?.seq ?? "";
    window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
    if (from === "waiting") {
      showToast({ id: "complete", text: `「${name}」を完了にしました。未回答の質問は取り下げました(戻せません)` });
    } else {
      showToast({
        id: "complete",
        text: `「${name}」を完了にしました`,
        action: {
          label: "取り消す",
          run: () => {
            void patchTask(id, { revert: true, from: "done" }, { label: `#${seq} の完了の取り消し` }).then(() =>
              window.dispatchEvent(new CustomEvent(REFRESH_EVENT))
            );
          },
        },
      });
    }
    onClose?.();
  };

  // 保存の連番。後から別の保存を始めていたら、表示と「保存済みの版」はそちらに任せる
  const saveSeqRef = useRef(0);
  const saveNow = async (payload: string): Promise<boolean> => {
    const mySeq = ++saveSeqRef.current;
    setSaveState("saving");
    setSaveError("");
    // 一覧の操作と同じ送信待ちの列に積んで、積んだ順に1本で送る。
    // 直接送ると、打ち切った古い版の再送が後の保存や一覧の操作を上書きした
    // 圏外で少しずつ直した時は、まだ送っていない前の編集に重ねる(送信待ちが1件ずつ増えていた)
    const res = await patchTask(id, JSON.parse(payload), {
      quiet: true,
      coalesce: true,
      label: `#${taskRef.current?.seq ?? ""} の編集`,
    });
    const latest = mySeq === saveSeqRef.current;
    if (res.ok) {
      if (!latest) return true;
      lastSavedRef.current = payload;
      setSaveState("saved");
      // 状態を変えた時は読み直す(判断待ちを抜けた後に、質問カードと案内が残らないように)
      // 作業中の予定日・時刻を先へ動かした時も、台帳が Todo に戻すので読み直して知らせる(27回目。「Doing」のまま見えていた)
      const sent = JSON.parse(payload);
      const wasStatus = taskRef.current?.status;
      const wasDoing = wasStatus === "doing";
      // #1370: 窓(モーダル・一覧の展開)の中で完了にしたら、保存できた後に閉じる。
      // 保存に失敗した・送信待ちの時は閉じない(下の分かれ道で、エラーか送信待ちを出す)。ページ(/tasks・/work)は閉じる先が無いので閉じない
      const closeAfterDone = !!onClose && sent.status === "done" && wasStatus !== "done" && doneByHandRef.current;
      if (wasDoing && !("status" in sent) && ("scheduledDate" in sent || "timeBlockStart" in sent)) {
        const now = res.task?.status;
        if (now && now !== "doing") showToast({ text: `予定を先へ動かしたので、作業中を解いて ${STATUS_LABELS[now] ?? now} にしました` });
        void load(false);
      }
      // #1021: 予定日(時刻)を締切より後へ動かすと、台帳が締切も揃える。欄に新しい締切を出し、取り消せるようにする
      // (出さないと、欄は古い締切のまま見え、次に締切を触ると古い日で戻していた)
      const prevDue = formRef.current.dueDate || null;
      const nowDue = res.task?.dueDate ?? null;
      if (res.task && !("dueDate" in sent) && ("scheduledDate" in sent || "timeBlockStart" in sent) && nowDue && nowDue !== prevDue) {
        setForm((f) => ({ ...f, dueDate: nowDue }));
        const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
        showToast({
          id: `due-follow-${id}`,
          text: `予定に合わせて、締切も ${md(nowDue)} に動かしました`,
          action: {
            label: "取り消す",
            run: () => {
              if (mountedRef.current) return setField("dueDate", prevDue ?? "");
              // 閉じた後は、直接送る(欄はもう無い)
              void patchTask(id, { dueDate: prevDue }, { label: `#${taskRef.current?.seq ?? ""} の締切の取り消し` }).then(() =>
                window.dispatchEvent(new CustomEvent(REFRESH_EVENT))
              );
            },
          },
        });
      }
      if ("status" in sent) {
        void load(false);
        if (withdrawingRef.current) {
          withdrawingRef.current = false;
          showToast({ text: "未回答の質問を取り下げました" });
        }
      }
      try {
        localStorage.removeItem(`todo:pending:${id}`);
      } catch {
        // ストレージ不可でも保存自体は成功している
      }
      if (closeAfterDone) closeDone(wasStatus);
      return true;
    }
    if (res.queued) {
      // 列に残っているので、つながれば送る
      if (withdrawingRef.current && "status" in JSON.parse(payload)) {
        withdrawingRef.current = false;
        showToast({ text: "質問の取り下げは送信待ちです。つながったら送ります" });
      }
      if (latest) {
        lastSavedRef.current = payload;
        setSaveState("queued");
      }
      return false;
    }
    // バリデーションエラー等: 再試行しても直らないので表示だけ
    if (latest) {
      setSaveError(jaError(res.error ?? ""));
      setSaveState("error");
    }
    return false;
  };

  useEffect(() => {
    if (!dirty.current || touchedRef.current.size === 0) return;
    if (touchedRef.current.has("title") && !form.title.trim()) return; // タイトル空では保存しない
    const timer = setTimeout(() => {
      const payload = buildPayload(form);
      if (payload === lastSavedRef.current || payload === "{}") return;
      void saveNow(payload);
    }, 700);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form, id]);

  // 前の版がオフラインで退避した未保存分(todo:pending)は、送信の列に移す。
  // 直接送ると列を追い越し、古い編集が後の操作を上書きするおそれがあった
  useEffect(() => {
    try {
      const pending = localStorage.getItem(`todo:pending:${id}`);
      if (pending) {
        enqueuePatch(id, JSON.parse(pending), `#${taskRef.current?.seq ?? ""} の編集`);
        localStorage.removeItem(`todo:pending:${id}`);
        void flushQueue();
      }
    } catch {
      // ストレージ不可・壊れた退避は捨てる
    }
    return () => {
      if (retryTimer.current) clearTimeout(retryTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // デバウンス中に閉じられても編集を失わない: アンマウント時に未保存分を即時flushする
  const formRef = useRef(form);
  formRef.current = form;
  useEffect(() => {
    return () => {
      if (!dirty.current || touchedRef.current.size === 0) return;
      const f = formRef.current;
      if (touchedRef.current.has("title") && !f.title.trim()) return;
      const payload = buildPayload(f);
      if (payload === lastSavedRef.current || payload === "{}") return;
      // 同じ中身の保存が列に残っていれば(送信中の自動保存など)積まない。同じ更新が2回届き、
      // 間にAIが同じ欄を変えると古い値で上書きした
      // 比べるのはこのタスクの列の最後の編集だけ(送信中の古い値と同じに戻した最後の編集を、積まずに失っていた)
      const key = JSON.stringify(JSON.parse(payload));
      const lastMine = readQueue().filter((q) => q.id === id).at(-1);
      if (lastMine && JSON.stringify(lastMine.patch) === key) return;
      // 送信待ちの列に積んでから送る。応答を待つ間に PWA が止められても、端末に残って次に送れる
      // (以前は応答を待ってから積んでいたので、返らないまま落ちると編集が消えた)
      enqueuePatch(id, JSON.parse(payload), `#${taskRef.current?.seq ?? ""} の編集`);
      void flushQueue();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const remove = async () => {
    if (!confirm("このタスクを削除しますか?")) return;
    try {
      const res = await fetchWithTimeout(`/api/tasks/${id}`, { method: "DELETE" });
      // 404 は既に削除済み(先の打ち切りで届いていた・別の端末やAIが消した)。どちらでも画面は閉じる
      if (!res.ok && res.status !== 404) {
        showToast({ text: `削除できませんでした: ${jaError((await res.json().catch(() => null))?.error ?? String(res.status))}`, tone: "error" });
        return;
      }
    } catch (err) {
      // 削除は送信待ちに積まない(取り消せないため)。応答が無いだけなら、届いたかを確かめる
      const timedOut = err instanceof DOMException && err.name === "AbortError";
      const gone = timedOut
        ? await fetchWithTimeout(`/api/tasks/${id}`).then((r) => r.status === 404).catch(() => false)
        : false;
      if (!gone) {
        showToast({
          text: timedOut
            ? "応答がありません。削除されたか確かめられませんでした。もう一度押すと確かめます"
            : "つながらないため削除できませんでした。電波の良い所でもう一度押してください",
          tone: "error",
        });
        return;
      }
    }
    window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
    if (onClose) onClose();
    else router.push("/inbox");
  };

  // 打ち切った追加を押し直した時に二重に作らないよう、同じ題名の間は同じ識別子(clientId)で送る
  // 打ち切りの記録は端末に残す(詳細を閉じて開き直すと記録が消え、照合せずに二重に作っていた)
  const subtaskKey = useMemo(() => persistedRef<{ title: string; clientId: string }>(`todo:timedout-subtask:${id}`), [id]);
  const subtaskTimedOut = useMemo(() => persistedRef<boolean>(`todo:timedout-subtask-flag:${id}`), [id]);
  // 開き直した時に打ち切ったサブタスクの追加があれば、子の一覧と照合する。届いていれば記録を消し、
  // 届いていなければ題名を入力欄に戻して押し直しを促す(題名が消えて知らせも無かった)
  const [subtaskNotice, setSubtaskNotice] = useState("");
  // 先に頼んだ下調べ(#458)。予定日が先のタスクの下調べだけを、AI 担当の子タスクにして今すぐ頼む
  const [prep, setPrep] = useState<PrepItem[]>([]);
  const [prepOpen, setPrepOpen] = useState(false);
  // 照合は開いた時に1回だけ。題名を欄に戻すのも1回だけ(空にしても読み直しのたびに埋め直していた)
  const subtaskChecked = useRef(false);
  const hasTask = !!task;
  useEffect(() => {
    const rec = subtaskKey.current;
    if (!rec || !subtaskTimedOut.current || !hasTask || subtaskChecked.current) return;
    subtaskChecked.current = true;
    // 題名でなく識別子で照合する(届いた後に子の題名を直すと、届いていないと見なしていた)
    void getJson(`/api/tasks?clientId=${encodeURIComponent(rec.clientId)}`).then((found) => {
        if (found && (found.tasks ?? []).length > 0) {
          subtaskKey.current = null;
          subtaskTimedOut.current = false;
          setSubtaskNotice("");
          return;
        }
        setSubtaskTitle((cur) => cur || rec.title);
        setSubtaskNotice(
          found
            ? `前回の「${rec.title}」の追加は応答がありませんでした`
            : `前回の「${rec.title}」の追加が届いたか確かめられませんでした`
        );
      });
  }, [subtaskKey, subtaskTimedOut, hasTask]);
  // 「やめる」の前に届いたかを識別子で確かめる(届いた子が黙って残り、「二重には作りません」の知らせと食い違った)
  const dropSubtaskRecord = async () => {
    const rec = subtaskKey.current;
    subtaskKey.current = null;
    subtaskTimedOut.current = false;
    setSubtaskNotice("");
    if (!rec) return;
    // 欄を書き直していれば残す
    setSubtaskTitle((cur) => (cur.trim() === rec.title ? "" : cur));
    const found = await getJson(`/api/tasks?clientId=${encodeURIComponent(rec.clientId)}`);
    if (found?.tasks?.length) {
      showToast({ id: "subtask", text: `「${rec.title}」は追加されていました。要らなければサブタスクの一覧から削除してください` });
      load(false);
    } else {
      showToast({ id: "subtask", text: found ? `「${rec.title}」の追加をやめました` : `「${rec.title}」が届いたか確かめられませんでした。開き直すと一覧で確かめられます` });
    }
  };
  // override: 帯の「もう一度追加」は、帯に出した元の題名で送る(欄を書き換えて押すと、元の題名を黙って捨てた)
  const addSubtask = async (override?: string) => {
    const title = (override ?? subtaskTitle).trim();
    if (!title) return;
    const prev = subtaskKey.current;
    if (prev && subtaskTimedOut.current && prev.title !== title) {
      // 打ち切った追加の後に題名を直した: 先に前の題名が届いたかを確かめる(直して押すと二重に作られた)
      const latest = await getJson(`/api/tasks?clientId=${encodeURIComponent(prev.clientId)}`);
      // 確かめられなければ送らない(届いていたら二重に作る)
      if (!latest) {
        setSubtaskNotice("前回の追加が届いたか確かめられませんでした。電波の良い所でもう一度押してください");
        return;
      }
      if ((latest.tasks ?? []).length > 0) {
        subtaskKey.current = null;
        subtaskTimedOut.current = false;
        setSubtaskNotice(`先ほどの「${prev.title}」は届いていました。直した題名も追加するなら「追加する」を押してください`);
        // 打ち切りのトーストを置き換える(「応答がありません」と食い違ったまま残っていた)
        showToast({ id: "subtask", text: `先ほどの「${prev.title}」は届いていました` });
        load(false);
        return;
      }
    }
    if (subtaskKey.current?.title !== title) {
      subtaskKey.current = { title, clientId: `sub-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}` };
    }
    // サブタスクは親と同じステータスで作る(親がDone/Archivedならtodo)。
    // 親Inboxの子が突然Todoビューに現れる違和感を防ぐ
    // 判断待ちは質問でしか入れないので、判断待ちの親の子は Todo で作る。
    // 他者待ちの親の子も Todo(相手を待つのは親の仕事。継ぐと相手なしの他者待ちができていた)
    const childStatus =
      task && !["done", "archived", "waiting", "waiting_ext"].includes(task.status) ? task.status : "todo";
    try {
      const res = await fetchWithTimeout("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, parentId: id, status: childStatus, clientId: subtaskKey.current.clientId }),
      });
      if (res.ok) {
        // 打ち切りの知らせが残っていたら、追加できたことに置き換える
        if (subtaskTimedOut.current) showToast({ id: "subtask", text: "サブタスクを追加しました" });
        subtaskTimedOut.current = false;
        subtaskKey.current = null;
        setSubtaskNotice("");
        // 欄を別の文に書き換えていれば残す(帯の元の題名で送った時)
        setSubtaskTitle((cur) => (cur.trim() === title ? "" : cur));
        load(false);
        window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
      } else {
        // 黙って失敗しない(入力は残す)
        showToast({ text: `サブタスクを追加できませんでした: ${(await res.json().catch(() => null))?.error ?? res.status}`, tone: "error" });
      }
    } catch (err) {
      // 打ち切りの時だけ印を立てる。圏外の失敗では消さない(前の打ち切りの照合を飛ばし、題名を直すと二重に作った)
      if (err instanceof DOMException && err.name === "AbortError") subtaskTimedOut.current = true;
      // 打ち切った直後から「もう一度追加/やめる」を出す(開き直すまで、押し直す手段が改行しか無かった)
      if (subtaskTimedOut.current) setSubtaskNotice(`「${title}」の追加は応答がありませんでした`);
      showToast({
        id: "subtask",
        text:
          err instanceof DOMException && err.name === "AbortError"
            ? "応答がありません。届いているかもしれません。もう一度押しても二重には作りません"
            : "オフラインのためサブタスクを追加できませんでした(入力は残してあります)",
        // 打ち切りは失敗と決まっていないので、置き換えの「追加しました」と同じ段に出す(上と下で入れ替わっていた)
        tone: err instanceof DOMException && err.name === "AbortError" ? undefined : "error",
      });
    }
  };

  const toggleChild = async (child: ApiTask) => {
    // 一覧の操作と同じ列で送る(圏外でも消えず、順番も守る)
    const res = await patchTask(
      child.id,
      { status: child.status === "done" ? "todo" : "done" },
      { label: `サブタスク「${child.title}」の${child.status === "done" ? "完了の取り消し" : "完了"}` }
    );
    if (res.ok) load(false);
    // 完了は送信待ちでも黙っていた(圏外で押しても手応えが無く、二度押しで同じ完了が積まれた)
    else if (res.queued) showToast({ id: "queued", text: "サブタスクの更新は送信待ちです。つながったら送ります" });
  };

  const [posting, setPosting] = useState(false);
  // 送っているのが、この画面か(開き直した画面と見分ける)
  const postingRef = useRef(false);
  // 添えた物のあるコメントを送っている間(#1794)。何十秒もかかる事がある。その間に書き足した文・足した写真・選び直した送り先は
  // 届かないので、変えられなくする。送っている途中で閉じて開き直した時も、同じに見える
  const sending = useSending(id);
  const locked = sending !== null;
  // 前の画面が送り終えたら、下書きを読み直す(届いていれば空、送れなければ書いた文が残っている)
  const watched = useRef(false);
  useEffect(() => {
    if (locked) {
      watched.current = !postingRef.current;
      return;
    }
    if (!watched.current) return;
    watched.current = false;
    try {
      setCommentRaw(localStorage.getItem(draftKey) ?? "");
    } catch {
      // 読めなければ、今の文を残す
    }
  }, [locked, draftKey]);
  // コメントに添える写真(#713)。貼り付け・写真のボタンで足す。AI画面の返信と同じ部品(#427)
  const picks = usePhotoPicks();
  // PDF・文字・zip・動画など(#1794)
  const filePicks = useFilePicks();
  const attached = picks.items.length + filePicks.items.length > 0;
  const [dropping, setDropping] = useState(false);
  /** 選んだ・貼った・落とした物を、写真とファイルに分けて添える */
  const attach = (list: File[]) => {
    if (locked) return;
    const { images, others } = splitImages(list);
    if (images.length) void picks.add(images);
    if (others.length) filePicks.add(others);
  };
  // コメントの欄を外して落とすと、ブラウザがそのファイルを開き、書きかけの画面が消える。欄の外では何もしない
  useEffect(() => {
    const guard = (e: DragEvent) => {
      if (e.defaultPrevented || !e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "none";
    };
    window.addEventListener("dragover", guard);
    window.addEventListener("drop", guard);
    return () => {
      window.removeEventListener("dragover", guard);
      window.removeEventListener("drop", guard);
    };
  }, []);
  const [postError, setPostError] = useState("");
  // 打ち切った(届いたか分からない)コメントの本文
  // after は送る前に見えていた最新の記録の時刻(台帳の時計)。それより後の同じ本文だけを「届いた」と見なす
  const commentTimedOut = useMemo(() => persistedRef<{ text: string; after: string }>(`todo:timedout-comment:${id}`), [id]);
  // 開き直した時に打ち切りの記録があれば、読み込んだ履歴と照合する。届いていれば下書きを消して知らせ、
  // 届いていなければ押し直しを促す(履歴に見えているのに「応答がありませんでした」と残っていた)
  useEffect(() => {
    const rec = commentTimedOut.current;
    if (!rec) return;
    if (!activity) {
      setPostError("前回の送信は応答がありませんでした。もう一度押すと、届いたかを確かめてから送ります");
      return;
    }
    const arrived = activity.some((a) => {
      if (!isSpoken(a) || a.actor !== "human" || a.createdAt <= rec.after) return false;
      try {
        const body = String(JSON.parse(a.detail ?? "{}").text ?? "");
        return isSentComment(body, rec.text);
      } catch {
        return false;
      }
    });
    if (arrived) {
      commentTimedOut.current = null;
      setPostError("");
      let draft = "";
      try {
        draft = localStorage.getItem(draftKey) ?? "";
      } catch {
        // 読めなければ下書きは残す
      }
      if (draft.trim() === rec.text) setComment("");
      showToast({ text: "先ほどのコメントは届いていました" });
    } else {
      setPostError("前回の送信は応答がありませんでした。もう一度押すと、届いたかを確かめてから送ります");
    }
  }, [commentTimedOut, activity]);
  /** 書いた文を送る。送れた(届いていた)時だけ true を返す(#632: 送れなかった時は、担当を替えない) */
  /** 送れたコメントの後始末。判断待ちの回答になった時・片付いた時を知らせる。詳細を開いたままなら true */
  const afterPosted = (posted: Record<string, unknown> | null): boolean => {
    commentTimedOut.current = null;
    setComment("");
    setCommentPreview(false);
    setSendMode("ai");
    setToPick(null);
    picks.clear();
    filePicks.clear();
    // 判断待ちへのコメントは、台帳が未回答の質問への回答にする。どちらになったかを知らせる
    const postedTask = posted?.task as { status?: string } | undefined;
    if ((posted?.answeredQuestion || posted?.archivedByComment) && postedTask?.status === "archived") {
      // コメント欄で「Archive する」と答えて片付いた: 質問カードで答えた時と同じく知らせて閉じる
      handleArchived(Number(posted?.withdrawnOthers ?? 0));
      return false;
    }
    if (posted?.answeredQuestion) {
      setCommentAnswered((c) => ({ id: Number(posted.answeredQuestion), n: (c?.n ?? 0) + 1 }));
      // どの質問への回答になったかと、残りの質問の数を出す(重ねた質問で、別の質問の回答になっても分からなかった)
      const q = String(posted.questionText ?? "");
      const head = q ? `「${q.length > 20 ? `${q.slice(0, 20)}…` : q}」への` : "質問への";
      const rest = Number(posted.remainingQuestions ?? 0);
      showToast({ text: `${head}回答として送りました${rest ? `(残りの質問 ${rest}件)` : ""}` });
    } else if (task?.status === "waiting" && !posted?.memo) {
      // 入力中に別の所で回答されていた: 回答にはならず、コメントとして残った
      showToast({ text: "質問は既に別の所で回答済みでした。書いた文はコメントとして残しました" });
    }
    // 報告待ちへのコメントは、続けての依頼になった(#1058)。報告の「続けて依頼する」と同じ知らせを出す
    if (posted?.continued) showToast({ text: `#${task?.seq} を続けて依頼しました。次のAIセッションに渡ります` });
    const what = [posted?.photos ? `写真 ${Number(posted.photos)}枚` : "", posted?.files ? `ファイル ${Number(posted.files)}個` : ""].filter(Boolean).join("・");
    const withPhotos = what ? `(${what})` : "";
    if (posted?.memo) showToast({ text: `自分用の覚え書きを残しました${withPhotos}` });
    else if (posted?.next) showToast({ text: `次の回(#${Number(posted.next)})の「${String(posted.sentTo)}」に送りました${withPhotos}` });
    else if (posted?.sentTo) showToast({ text: `「${String(posted.sentTo)}」に送りました${withPhotos}` });
    else if (withPhotos) showToast({ text: `${what}を添えて送りました` });
    // 後ろの画面も読み直す(この詳細も、知らせを受けて読み直す)。報告に返すと AIの番に移るので(#714)、
    // ふつうのコメントでも知らせる。知らせていなかったので、AI画面は次の読み直し(15秒)まで「あなたの番」のままだった
    window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
    return true;
  };
  /**
   * 写真を添えたコメント(#713)。本文と写真を multipart で1回に送る(写真だけ届いて本文が届かない、を作らない)。
   * 文が空でも、写真だけで送れる。応答が切れた時は、届いたかを確かめずに知らせる(写真は送り直すと2回付くため)
   */
  // 今の様子で、送った文がどう届くか(#1792)。様子はサーバーと同じ関数で決める。保存を待つ間の付け替えも見えるように、欄の値で見る
  const sendTask = task && { ...task, status: form.status, assigneeType: form.assigneeType, assigneeId: form.assigneeId, steps: task.steps ?? [], waitingFor: task.status === form.status ? task.waitingFor : null };
  const pendingReport = !!task && isReportPending(task);
  const holder = send?.holder ?? null;
  // 相手が決まっている時(質問した AI・報告した AI・作業中の AI)は、その AI。担当の AI がいれば、その AI。無ければ、サーバーの初めの値
  const fixedTo = !!holder || pendingReport || form.status === "waiting";
  const sendAi = fixedTo ? (send?.ai ?? "") : (toPick ?? (form.assigneeType === "ai" && form.assigneeId ? form.assigneeId : (send?.ai ?? "")));
  const how = sendTask ? sendCase(sendTask, { to: sendAi, pending: pendingReport, holder, next: !!send?.next }) : "mine";
  const memoOn = sendMode === "memo" || how === "closed";
  const aiName = (sid: string | null | undefined) => (sid ? actorInfo(`ai:${sid}`).label : "AI");
  /** 送る時に付ける印。覚え書きは AI を呼ばない。報告待ちは、続けての依頼として送る(#1058) */
  const sendWith = () => (memoOn ? { memo: true } : { ...(continuesReport(task) ? { continue: true } : {}), ...(sendAi ? { to: sendAi } : {}) });
  const postWithPhotos = async (text: string): Promise<boolean> => {
    setPosting(true);
    setPostError("");
    postingRef.current = true;
    setSending(id, { ratio: null });
    // 動画などを先に送っている間の割合。この間に止まったなら、コメントはまだ届いていない
    let upTo: number | null = null as number | null;
    try {
      const form = new FormData();
      form.append("text", text);
      for (const [k, v] of Object.entries(sendWith())) form.append(k, v === true ? "1" : String(v));
      picks.appendTo(form);
      // 動画や zip は、先に少しずつ送る。途中で切れたら、もう一度「送る」を押すと続きから送る
      upTo = 0;
      await filePicks.upload((r) => setSending(id, { ratio: (upTo = Math.floor(r * 100)) }));
      upTo = null;
      filePicks.appendTo(form);
      return afterPosted(await postPhotos(`/api/tasks/${id}/comments`, form, filePicks.items.length ? FILE_TIMEOUT_MS : undefined));
    } catch (err) {
      if (upTo !== null) {
        setPostError(err instanceof UploadRefused ? `送れませんでした: ${err.message}` : `ファイルを ${upTo}% まで送った所で、電波が切れました。もう一度「送る」を押すと、続きから送ります(書いた文と、添えた物は残してあります)`);
      } else if (err instanceof DOMException && err.name === "AbortError") {
        setPostError("応答がありません。届いているかもしれません。下のコメントに出ていないかを確かめてから、送り直してください");
      } else {
        setPostError(`送れませんでした: ${jaError(err instanceof Error ? err.message : "")}(書いた文と、添えた物は残してあります)`);
      }
      // 送っている間に、このタスクを閉じていた。書いた文は下書きに残るが、添えた物は選び直しになる
      if (!mountedRef.current) showToast({ text: `#${task?.seq} のコメントを送れませんでした。タスクを開いて、もう一度添えて送ってください` });
      return false;
    } finally {
      setPosting(false);
      setSending(id, null);
      postingRef.current = false;
    }
  };
  const postComment = async (): Promise<boolean> => {
    const text = comment.trim();
    if (posting || locked || picks.busy || picks.over || filePicks.over || filePicks.busy) return false;
    if (attached) return postWithPhotos(text);
    if (!text) return false;
    setPosting(true);
    setPostError("");
    // 送る前に見えていた最新の記録の時刻(打ち切った時に、これより後に届いたかを確かめる)
    const sentAfter = commentTimedOut.current ? commentTimedOut.current.after : activity?.[0]?.createdAt ?? null;
    try {
      // 前の送信が打ち切られていたら、届いていないかを先に確かめる(押し直しで同じコメントが2件付いた)
      // 照合は打ち切った時の本文で行う(1文字直して押し直すと、2件付いていた)
      // 送る前の履歴を取れていなかった時は照合できない(古い同じ本文を「届いた」と取り違えた)
      const pendingCheck = commentTimedOut.current;
      if (pendingCheck) {
        const recent = await getJson(`/api/tasks/${id}`);
        // 確かめられなければ送らない(届いていたら2件付く)
        if (!recent) {
          setPostError("前回の送信が届いたか確かめられませんでした。電波の良い所でもう一度押してください");
          return false;
        }
        // 同じ本文の古いコメント(別の日の「OK」など)を、届いた物と取り違えない
        const arrived = (recent?.activity ?? []).some((a: { action: string; actor: string; detail: string | null; createdAt: string }) => {
          if (!isSpoken(a) || a.actor !== "human" || a.createdAt <= pendingCheck.after) return false;
          try {
            const body = String(JSON.parse(a.detail ?? "{}").text ?? "");
            // 判断待ちへのコメントは回答、報告待ちへのコメントは続けての依頼として残る(#1058)
            return isSentComment(body, pendingCheck.text);
          } catch {
            return false;
          }
        });
        // 前の文を直した物(書き出しが同じ)なら止めて決めてもらう。まったく別の文なら止めずに送る
        // (記録が残ったまま別のコメントを書くと、2回押さないと送れなかった)
        const head = (t: string) => t.slice(0, Math.min(8, t.length));
        const edited = text.startsWith(head(pendingCheck.text)) || pendingCheck.text.startsWith(head(text));
        if (arrived && pendingCheck.text !== text) {
          commentTimedOut.current = null;
          if (edited) {
            showToast({ text: "先ほどの文は届いていました。直した文も送るなら、もう一度押してください" });
            load(false);
            return false;
          }
          // まったく別の文は、そのまま送る(届いていた前の文と取り違えて、書いた文を送らずに消していた)
          showToast({ text: "先ほどの文も届いていました" });
        }
        if (arrived && pendingCheck.text === text) {
          commentTimedOut.current = null;
          setComment("");
          showToast({ text: "先ほどのコメントが届いていました" });
          load(false);
          return true;
        }
      }
      const res = await fetchWithTimeout(`/api/tasks/${id}/comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // 報告待ちなら、続けての依頼として送る(#1058)。台帳も報告待ちかを見直し、外れていればふつうのコメントにする
        body: JSON.stringify({ text, ...sendWith() }),
      });
      if (res.ok) {
        return afterPosted(await res.json().catch(() => null));
      } else {
        setPostError("コメントを送信できませんでした(本文は保持しています)");
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        if (sentAfter !== null) {
          commentTimedOut.current = { text, after: sentAfter };
          setPostError("応答がありません。届いているかもしれません。もう一度押すと、届いたかを確かめてから送ります");
        } else {
          setPostError("応答がありません。届いたかを確かめられないため、履歴を読み込んでから送り直してください");
        }
      } else {
        setPostError("オフラインのため送信できませんでした(本文は保持しています)");
      }
    } finally {
      setPosting(false);
    }
    return false;
  };

  if (notFound) return <div className="empty">タスクが見つかりません</div>;
  if (!task) return <div className="empty">{loadFailed ? "オフラインのため未取得です。接続すると読み込みます" : "読み込み中…"}</div>;

  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    dirty.current = true;
    touchedRef.current.add(key);
    setForm((prev) => ({ ...prev, [key]: e.target.value }));
  };

  const linkLines = form.links
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  const setField = (key: keyof typeof form, value: string) => {
    dirty.current = true;
    touchedRef.current.add(key);
    if (key === "status") doneByHandRef.current = false;
    setForm((prev) => ({ ...prev, [key]: value }));
  };
  /** 人間が状態を選んだ(状態の欄・作業モードの「完了」)。Done なら、保存できた後に窓を閉じる(#1370) */
  const pickStatus = (next: string) => {
    setField("status", next);
    doneByHandRef.current = next === "done";
  };

  // 関連資料を足す。説明があれば「[説明](パス/URL)」の1行にする(#480)
  const addLink = () => {
    const v = newLink.trim();
    if (!v) return;
    setField("links", [...linkLines, formatLink(newLinkLabel, v)].join("\n"));
    setNewLink("");
    setNewLinkLabel("");
  };

  const assigneeName = (a: { type: "human" | "ai"; id: string }) => (a.type === "human" ? "自分" : a.id ? actorInfo(`ai:${a.id}`).label : "AI(どれでも)");
  /**
   * 担当を変え、誰にしたかを知らせる。数秒だけ取り消せる(#632)。
   * AI に変える時、Inbox と Backlog の物は Todo へ移す(そのままだと、AI が拾わない)
   */
  const changeAssignee = (next: { type: "human" | "ai"; id: string }) => {
    const before = { type: form.assigneeType, id: form.assigneeId, status: form.status };
    const moved = next.type === "ai" && movesToTodo(before.status);
    setAssigneeAsk(null);
    setToPick(null);
    setField("assigneeType", next.type);
    setField("assigneeId", next.id);
    if (moved) setField("status", "todo");
    showToast({
      id: `assignee-${id}`,
      text: `担当を「${assigneeName(next)}」に変えました${moved ? "(Todo に移しました)" : ""}`,
      action: {
        label: "取り消す",
        run: () => {
          if (mountedRef.current) {
            setField("assigneeType", before.type);
            setField("assigneeId", before.id);
            if (moved) setField("status", before.status);
            return;
          }
          void patchTask(id, { assigneeType: before.type, assigneeId: before.id, ...(moved ? { status: before.status } : {}) }, { label: `#${task.seq ?? ""} の担当の取り消し` }).then(() =>
            window.dispatchEvent(new CustomEvent(REFRESH_EVENT))
          );
        },
      },
    });
  };
  // AI の担当の物を、1回で自分に戻すボタンを出すか。AI が着手していない物(#823)と、送った文の作業を AI が始めて担当が変わった物(#1792)
  const takeBackOn =
    canTakeBack({ assigneeType: form.assigneeType, status: form.status, claimedBy: task.claimedBy, reportPending: pendingReport }) ||
    (form.assigneeType === "ai" && !!send?.taken && !["done", "archived", "waiting"].includes(form.status) && !pendingReport);

  // 開始を動かしたら、終わりも同じだけ動かす(長さを保つ)。初めて置く時は、その時点の予定日の日に置く
  const setBlockStart = (value: string) => {
    const toMin = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
    const hm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
    if (!form.blockDate) setField("blockDate", form.scheduledDate || form.dueDate || todayLocal());
    if (value && form.blockStart && form.blockEnd) {
      const end = toMin(form.blockEnd) + toMin(value) - toMin(form.blockStart);
      setField("blockEnd", end > toMin(value) && end < 24 * 60 ? hm(end) : "");
    }
    setField("blockStart", value);
  };

  // AIの報告を選ぶ欄を出すか。報告待ち(作業中のまま。#459)と、AIの報告を完了にした物
  const showReport = isReportPending(task) || (task.status === "done" && !!task.completedBy?.startsWith("ai:") && !!task.reviewedAt);
  // 答え待ちの物(#1758)。全文と答える所を1つにまとめ、置き場だけを替える
  const asking: "report" | "question" | null =
    showReport && !task.reviewedAt ? "report" : task.status === "waiting" && form.status === "waiting" ? "question" : null;
  const reported = latestReport(activity);
  const reportPanel = (
    <ReportPanel
      task={task}
      report={reported?.text ?? ""}
      at={reported?.at ?? task.reportedAt ?? null}
      decisions={readDecisions(reported?.detail.decisions)}
      decided={readDecided(reported?.detail.decided)}
      purpose={purpose}
      tidy={tidy}
      lastReview={latestReview(activity)}
      onChanged={() => load(true)}
      // #1370: 報告の「完了にする」も、窓(モーダル・一覧の展開)の中なら、送れた後に閉じる
      onApproved={onClose}
    />
  );
  const askBody =
    asking === "report" ? (
      reportPanel
    ) : asking === "question" ? (
      <>
        <PurposeLine text={purpose} />
        <QuestionCards
          taskId={task.id}
          onList={setOpenQs}
          answeredViaComment={commentAnswered}
          onAnswered={() => load(true)}
          onAnsweredElsewhere={() => {
            if (!withdrawingRef.current) setAnsweredElsewhere(true);
          }}
          onArchived={handleArchived}
        />
      </>
    ) : null;
  const commentFolded = !!asking && askPlace === "side" && !writing && !comment.trim() && !attached;
  const askLabel = asking === "report" ? "📦 報告を読む" : `❓ 質問に答える${openQs.length > 1 ? `(${openQs.length}件)` : ""}`;

  // 広い画面のモーダルでは、読む欄(左)と書く欄(右)を横に並べる(#632。説明を読みながら書けるように)。狭い画面と一覧の中では、今までどおり縦に並ぶ
  // 作業モード(#743)では、手順・説明・コメントを上に置き、設定の欄を下にたたむ(並べ替えは CSS の .detail-work)
  return (
    <div className={`detail-cols${work ? ` detail-work${settingsOpen ? "" : " settings-closed"}` : ""}`}>
      <div className="detail-main">
      {work && (
        <WorkHead
          task={task}
          status={form.status}
          canComplete={!isReportPending(task) && !["archived", "waiting"].includes(form.status)}
          onComplete={() => pickStatus("done")}
        />
      )}
      <div className="modal-head">
        {task?.seq != null && (
          <>
            <CopyButton text={`#${task.seq} ${form.title}`} title="ID+タスク名をコピー" />
            <span className="task-id">#{task.seq}</span>
          </>
        )}
        {/* チャットで相談するために、中身をまとめてコピーする(#435)。題名・説明・受け入れ条件・サブタスクだけを入れる */}
        <button
          type="button"
          className="consult-copy"
          title="題名・手順・説明・受け入れ条件・サブタスクを、チャットに貼れる文でコピーします"
          onClick={async () => {
            // 文の欄は、保存前の書きかけも入れる(書いてすぐ相談したい時に、古い文が出ないように)
            const typed = { ...task, title: form.title, description: form.description || null, acceptance: form.acceptance || null };
            const text = consultText({ task: typed, children });
            if (await copyText(text)) showToast({ text: `${task.seq !== null ? `#${task.seq} の` : ""}中身をコピーしました。チャットに貼って相談できます` });
            else showToast({ text: "コピーできませんでした", tone: "error" });
          }}
        >
          相談用にコピー
        </button>
        {/* 秘書に聞く(#1564)。タスクの窓を開いたまま、秘書の窓を開く。書く欄が空なら、このタスクの番号を入れる */}
        <button
          type="button"
          className="consult-copy ask-secretary"
          title={`このタスクの窓を開いたまま、${secretary}と話します。書く欄が空なら、このタスクの番号を入れます`}
          onClick={() => askAboutTask(task.seq)}
        >
          {secretary}に聞く
        </button>
        {/* ピン留め(#705)。一時の作業台に置く。状態・担当・やる日は変えない。完了・Archive の間は付けられない */}
        {!["done", "archived"].includes(task.status) && (
          <button
            type="button"
            className={`pin-toggle ${task.pinnedAt ? "on" : ""}`}
            aria-pressed={!!task.pinnedAt}
            title={task.pinnedAt ? "ピンを外します" : "ホライズンの一番上とメニューに、このタスクを置きます"}
            onClick={async () => {
              const on = !task.pinnedAt;
              const before = task.pinnedAt ?? null;
              // 押した手応えを先に返す。送れなければ元に戻す(送信待ちなら、そのまま見せる)
              setTask((cur) => (cur ? { ...cur, pinnedAt: on ? new Date().toISOString() : null } : cur));
              const ok = await togglePin({ id: task.id, seq: task.seq, title: form.title || task.title }, on);
              if (!ok && !readQueue().some((q) => q.id === task.id && "pinned" in q.patch)) {
                setTask((cur) => (cur ? { ...cur, pinnedAt: before } : cur));
              }
            }}
          >
            <PinIcon size={12} />
            {task.pinnedAt ? "ピン留め中" : "ピン"}
          </button>
        )}
        {/* 今日やる(#1477)。ホームの一番上の「今日やる」に上げる。朝4時に外れる。済んだ・Archive には新しく付けない */}
        <TodayFlag task={task} label onChange={(t) => setTask((cur) => (cur ? { ...cur, todayOn: t.todayOn, todayAt: t.todayAt, todayNo: t.todayNo, todayBy: t.todayBy } : cur))} />
        {/* あとで(#1138)。AI の画面の「あとで」にしまう。しまえる物(AI の番・質問・報告)を開いた時だけ出す。
            窓の中では、しまえたら窓を閉じる(#1497)。未保存の編集は、閉じる時のアンマウントで保存される */}
        <AsideControl task={task} onAside={onClose} />
        {/* 作業モード(#743)。画面を左右に分けて作業する時に、このタスクだけを幅いっぱいに出す。スマホは今の形のまま(CSS で隠す) */}
        {!work && (
          <button
            type="button"
            className="work-open"
            title="このタスクだけを、画面の幅いっぱいに出します(手順に済みの印を付けられます)"
            onClick={() => {
              onClose?.();
              enterWork(router, task);
            }}
          >
            作業モード
          </button>
        )}
        {saveState !== "idle" && (
          <span
            className={`save-state ${saveState}`}
            title={saveState === "queued" ? "つながったら自動で送ります" : saveState === "error" && saveError ? saveError : undefined}
          >
            {saveState === "saving"
              ? "保存中…"
              : saveState === "error"
                ? `⚠ 保存できませんでした${saveError ? `: ${saveError}` : ""}`
                : saveState === "queued"
                  ? "送信待ち"
                : "✓ 保存済み"}
          </span>
        )}
      </div>
      {task.claimedBy &&
        task.claimedAt &&
        Date.now() - new Date(task.claimedAt).getTime() < 24 * 3600_000 &&
        !["done", "archived"].includes(task.status) && (
          <div className="claim-banner" title={task.claimedBy}>
            ⚙ {actorInfo(task.claimedBy).label} が作業中(24時間で自動解除)。編集は作業と衝突することがあります
          </div>
        )}
      {/* 答え待ちの報告と質問は、右のコメントの欄(スマホの窓では、下からせり上がる面)に出す(#1758。長い質問が、説明を下へ押し出していた)。
          窓でない所では、頭から離れるので、1行の案内だけを置く */}
      {asking && askPlace === "flow" && (
        <div className="ask-jump" role="status">
          {asking === "report" ? "📦 AI の報告が届いています" : `❓ AI の質問が${Math.max(1, openQs.length)}件あります`}
          <button type="button" className="btn small" onClick={() => askRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}>
            {asking === "report" ? "報告を読む" : "質問に答える"}
          </button>
        </div>
      )}
      {asking && askPlace === "sheet" && (
        <AskSheet key={asking} label={askLabel} name={asking === "report" ? "AI の報告" : "AI の質問"} startOpen={answerFirst}>
          {askBody}
        </AskSheet>
      )}
      {/* 完了にした後は「完了にしました」の1行だけ */}
      {showReport && !asking && reportPanel}
      {/* 返した後(続けて依頼する・自分で続ける)も、合流した元のタスクは、ここからまとめて閉じられる(#1743) */}
      {!showReport && <ReportTidy key={task.id} taskId={task.id} title={task.title} tidy={tidy} onChanged={() => load(true)} />}
      {pendingMove && (
        <div className="question-notice" role="status">
          送信待ちの変更があります: {pendingMove} へ(つながったら送ります)
        </div>
      )}
      {/* 仕事の節目に、逆引きリファレンスのその場面の型を出す(使ったら履歴に1行残る) */}
      {/* 状態を戻したら消す(Todo に戻した後も「Archive しました」が残っていた) */}
      {archivedHere && task.status === "archived" && (
        <div className="question-notice" role="status">
          タスクを Archive しました。Archived の一覧で見られます
          {archivedHere.others ? `。他の質問 ${archivedHere.others}件も取り下げました` : ""}
        </div>
      )}
      {/* 別の所(ベル・他の端末)で回答された時は、質問カードが消えた跡地に知らせる */}
      {answeredElsewhere && task.status !== "waiting" && (
        <div className="question-notice" role="status">
          この質問は別の所で回答されました
        </div>
      )}
      {/* 長い題名も全文が見えるよう折り返す(1行の入力欄では、スマホで後ろが切れていた。#282)。改行は入れない */}
      <AutoTextarea
        className="title-input"
        value={form.title}
        onChange={(e) => {
          e.target.value = e.target.value.replace(/\n+/g, " ");
          set("title")(e);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) e.preventDefault();
        }}
        enterKeyHint="done"
        placeholder="タスク名"
        minHeight={0}
      />
      {/* タスクのしおり(#1122 の B)。「次にやる事」の1行を、題名のすぐ下に出す。間が空いて開いた時に、まず読めるように */}
      {task && !work && (
        <ResumeNote
          task={task}
          // しおりの欄だけを替える(書きかけの題名や説明を、読み直した値で消さない)
          onSaved={(t) => setTask((cur) => (cur ? { ...cur, resumeNote: t.resumeNote, resumeNoteAt: t.resumeNoteAt, resumeNoteBy: t.resumeNoteBy } : cur))}
        />
      )}
      {/* 今日やりたい事と、今日の準備(#1478)。手を付ける時にすぐ見えるよう、題名のすぐ下に出す */}
      {task && !work && (
        <TodayWishBox
          task={task}
          prep={prep}
          onStatus={(t) => setTask((cur) => (cur ? { ...cur, todayStatus: t.todayStatus, todayStatusAt: t.todayStatusAt, todayStatusBy: t.todayStatusBy } : cur))}
        />
      )}
      {/* なぜ今これをやっているかの話(#1757)。このタスクが出てくる段から開く */}
      <PathLinks
        paths={paths}
        onGo={(href) => {
          onClose?.();
          router.push(href);
        }}
      />
      {/* 手順(#666)。人間がやる動作を、題名のすぐ下に、番号つきで出す。AI が人間に渡すタスクには、必ず書かせる(lib/stepRules.ts)。
          手順の無いタスク(人間が自分で作った物・前に作られた物)では、欄を出さない。
          直すのは AI(update_task の steps)。1段目では、画面からは直せない(AIの要約・現状と同じ扱い)。
          行の中の開く先はリンクに、打つ物は押すとコピーできる形にする。見出しの横で、手順の全部もコピーできる(#671) */}
      {work && !!task?.steps?.length && <WorkSteps taskId={task.id} steps={task.steps} />}
      {!work && !!task?.steps?.length && (
        <div className="task-steps" aria-label={STEPS_LABEL}>
          <div className="task-steps-head">
            <span className="task-steps-label">{STEPS_LABEL}</span>
            <CopyButton text={stepsPlain(task.steps)} title="手順をコピー" />
          </div>
          <ol>
            {task.steps.map((step, i) => (
              <li key={i}>
                <StepText text={step} />
              </li>
            ))}
          </ol>
        </div>
      )}
      {/* AIが保つ要約・現状(人間の題名・説明とは別。AIだけが set_ai_digest で書き換える) */}
      {task?.aiDigest && (
        <div className="ai-digest" aria-label="AIの要約・現状">
          <span className="ai-digest-label">AIの要約・現状</span>
          <DigestLines text={task.aiDigest} />
        </div>
      )}
      {editingDesc || !form.description.trim() ? (
        // フォーカスが書式のボタンへ移っても、編集のままにする(外へ出た時だけ読む表示に戻す)
        <div
          className="md-edit"
          onFocus={() => setEditingDesc(true)}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setEditingDesc(false);
          }}
        >
          <AutoTextarea
            ref={descRef}
            className="desc-input"
            value={form.description}
            onChange={set("description")}
            placeholder="説明を追加…(**太字** `code` ```ブロック``` - 箇条書き)"
            minHeight={44}
            autoFocus={editingDesc}
          />
          {editingDesc && <MdToolbar target={descRef} value={form.description} onChange={(v) => setField("description", v)} />}
        </div>
      ) : (
        <div
          className="desc-render"
          title="クリックで編集"
          onClick={(e) => {
            // リンクのクリックは編集モードに入らずそのまま開く
            if ((e.target as HTMLElement).closest("a")) return;
            // コードの囲みは、押しても編集に替えない(#740。中の文字を選んで写せるように。編集は囲みの外を押す)
            if ((e.target as HTMLElement).closest(".code-block")) return;
            // 文字を選んだ時(なぞって離した時)も、編集に替えない
            if (window.getSelection()?.toString()) return;
            setEditingDesc(true);
          }}
        >
          <CommentBody text={form.description} />
        </div>
      )}
      {/* 作業モード(#743)の設定の欄。この印より後ろ(状態・日付・受け入れ条件・関連資料・サブタスク・前提・写真)を、たたむ */}
      {work && (
        <button type="button" className="work-settings-toggle" aria-expanded={settingsOpen} onClick={() => setSettingsOpen((v) => !v)}>
          {settingsOpen ? "▾" : "▸"} 設定(状態・日付・関連資料・サブタスク)
        </button>
      )}
      <div className="meta-row">
        {/* 他者待ちは誰(何)を待っているかを常に見せる(畳んだ欄の中だと催促したい時に分からない) */}
        {form.status === "todo" && isWaitingOn({ status: "todo", waitingFor: form.waitingFor }) && (
          <span className="meta-chip waiting-chip" title="待ち相手(他者待ち)">
            ⏳ 待ち: {form.waitingFor}
            <button
              type="button"
              className="waiting-chip-x"
              aria-label="待ちを解く"
              title="待ちを解く(Todo のまま)"
              onClick={() => setField("waitingFor", "")}
            >
              ×
            </button>
          </span>
        )}
        <StatusPicker
          status={form.status}
          withLabel
          // 判断待ちを抜けると未回答の質問は取り下げられ、戻せない(一覧の移動と同じく、押す前に伝える)。
          // 他者待ちの相手を書かせる前に聞く
          confirmLeave={() => {
            if (task.status !== "waiting") return true;
            if (!confirm("未回答の質問を取り下げます(戻せません)。よろしいですか?")) return false;
            withdrawingRef.current = true;
            return true;
          }}
          onChange={pickStatus}
          // 他者待ちは、一覧・長押しシートと同じく誰(何)を待つかを聞く
          // 他者待ちは「Todo + 待ち相手」で持つ(lib/place.ts)
          onWaitFor={(who) => {
            setField("waitingFor", who);
            setField("status", "todo");
          }}
          waitingFor={form.status === "todo" ? form.waitingFor : null}
        />
        {/* やる日(予定日)を先に置き、今日/明日/+1w もやる日を動かす。締切は外部との約束専用 */}
        <label className="meta-chip" title="予定日(やる日)">
          予定
          <input type="date" value={form.scheduledDate} onChange={set("scheduledDate")} />
        </label>
        <span className="due-quick">
          {(() => {
            const d = new Date();
            const fmt = (dd: Date) =>
              `${dd.getFullYear()}-${String(dd.getMonth() + 1).padStart(2, "0")}-${String(dd.getDate()).padStart(2, "0")}`;
            const tomorrow = new Date(d);
            tomorrow.setDate(d.getDate() + 1);
            const week = new Date(d);
            week.setDate(d.getDate() + 7);
            return (
              <>
                <button title="予定日を今日に" onClick={() => setField("scheduledDate", fmt(d))}>今日</button>
                <button title="予定日を明日に" onClick={() => setField("scheduledDate", fmt(tomorrow))}>明日</button>
                <button title="予定日を1週間後に" onClick={() => setField("scheduledDate", fmt(week))}>+1w</button>
              </>
            );
          })()}
        </span>
        {/* 時間枠(タイムラインに置く時刻)。ドラッグできないスマホでも、ここから置ける */}
        <span className="meta-chip block-chip" title="時間枠(タイムラインに置く時刻)">
          時間
          {/* どの日に置くかを出す(時刻だけでは、締切の日へ黙って置かれても気づけなかった) */}
          {form.blockStart && <span className="block-day">{blockDayLabel(blockDay(form))}</span>}
          <input
            type="time"
            step={900}
            aria-label="時間枠の開始"
            value={form.blockStart}
            onChange={(e) => setBlockStart(e.target.value)}
          />
          {form.blockStart && (
            <>
              –
              <input type="time" step={900} aria-label="時間枠の終了" value={form.blockEnd} onChange={set("blockEnd")} />
              <button
                type="button"
                className="block-clear"
                title="時間枠を外す"
                onClick={() => {
                  setField("blockStart", "");
                  setField("blockEnd", "");
                  setField("blockDate", "");
                }}
              >
                ×
              </button>
            </>
          )}
        </span>
        {/* 見積りの案(#1539)。見積りの欄は「その他」に畳んであるので、案はここに出す */}
        <EstimateHintChip task={task} estimateMin={form.estimateMin} onTake={(m) => setField("estimateMin", String(m))} />
        <label
          className={`meta-chip ${form.dueDate && form.dueDate < todayLocal() ? "due-overdue" : ""}`}
          title={form.dueDate && form.dueDate < todayLocal() ? "締切超過" : "締切(外部との約束)"}
        >
          締切
          <input type="date" value={form.dueDate} onChange={set("dueDate")} />
        </label>
        {/* 期間の印(#737)。期間の間は毎日の持ち越しに出さない。
            箱はいつも出す(#789。日付が片方だけの時に箱が消え、人間は「期間の設定が消えた」と思った)。
            予定日と締切がそろい、予定日が前の時だけ押せる。足りない時は薄く出し、押すと何を入れれば選べるかを出す */}
        {(() => {
          const why = spanBlocked(form.scheduledDate, form.dueDate);
          if (!why) {
            return (
              <label
                className={`meta-chip span-toggle ${form.span === "1" ? "on" : ""}`}
                title="予定日から締切までを期間にする。期間の間は、毎日の持ち越しに出さず、ホームの「期間中」に1行だけ出す"
              >
                <input type="checkbox" checked={form.span === "1"} onChange={(e) => setField("span", e.target.checked ? "1" : "")} />
                期間にする
              </label>
            );
          }
          return (
            <>
              <button
                type="button"
                className="meta-chip span-toggle span-unavailable"
                aria-disabled="true"
                aria-describedby={spanHint ? "span-hint" : undefined}
                title={why}
                onClick={() => setSpanHint(true)}
              >
                <span className="span-box" aria-hidden="true" />
                期間にする
              </button>
              {spanHint && (
                <span id="span-hint" className="span-hint" role="status">
                  {why}
                </span>
              )}
            </>
          );
        })()}
        <label className="meta-chip" title="優先度">
          <select value={form.priority} onChange={set("priority")}>
            <option value="">{PRIORITY_NONE_LABEL}</option>
            {Object.entries(PRIORITY_LABELS).map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {/* 担当は「自分 / AI(どれでも) / 名指しのAI」から選ぶ(セッション名を文字で打たせない) */}
        <label className="meta-chip" title={form.assigneeId ? `担当: ${form.assigneeId}` : "担当"}>
          <select
            value={form.assigneeType === "ai" ? `ai:${form.assigneeId}` : "human"}
            onChange={(e) => {
              let v = e.target.value;
              if (v === RENAME_AI) {
                // 選んでいるAIに呼び名を付ける(「事業AI」など。空で外す)
                const id = form.assigneeId;
                const name = window.prompt(`「${id}」の呼び名(例: 事業AI)。空にすると外す`, actorInfo(`ai:${id}`).label);
                if (name === null) return;
                void fetch("/api/ai-sessions", {
                  method: "PUT",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ id, alias: name }),
                })
                  .then((r) => (r.ok ? r.json() : r.json().then((e) => Promise.reject(e))))
                  .then((d: { aliases: Record<string, string> }) => {
                    rememberAiAliases(d.aliases);
                    reloadAiSessions();
                  })
                  .catch((e: { error?: string }) => window.alert(e?.error ?? "呼び名を保存できませんでした"));
                return;
              }
              if (v === OTHER_AI) {
                const typed = window.prompt("担当AIのセッション名(例: claude-code:haruki)", form.assigneeId)?.trim();
                if (!typed) return;
                // タスクを読まない AI は、変える前に断る(#1716)。保存で断ると「変えました」の後に誤りが出る
                const refused = tasklessError(typed.replace(/^ai:/, ""));
                if (refused) return window.alert(refused);
                v = `ai:${typed}`;
              }
              // すぐには残さず、確かめる(#384。スマホの選択の輪を指がかすめただけで、AIの担当に変わって保存された)
              const next = { type: v === "human" ? ("human" as const) : ("ai" as const), id: v === "human" ? "" : v.slice(3) };
              if (next.type === form.assigneeType && next.id === form.assigneeId) return setAssigneeAsk(null);
              setAssigneeAsk(next);
            }}
          >
            <option value="human">担当: 自分</option>
            <option value="ai:">担当: AI(どれでも)</option>
            {aiChoices(aiSessions, otherAiSessions.includes(form.assigneeId) ? "" : form.assigneeId).map((id) => (
              <option key={id} value={`ai:${id}`}>
                担当: {aiOptionLabel(id)}
              </option>
            ))}
            {/* 呼び名の無いセッションは下にまとめる(頼む相手を探しやすくする) */}
            {otherAiSessions.length > 0 && (
              <optgroup label="ほかのAI(呼び名なし)">
                {otherAiSessions.map((id) => (
                  <option key={id} value={`ai:${id}`}>
                    担当: {aiOptionLabel(id)}
                  </option>
                ))}
              </optgroup>
            )}
            <option value={OTHER_AI}>ほかのAIを入力…</option>
            {form.assigneeType === "ai" && form.assigneeId && <option value={RENAME_AI}>このAIの呼び名を付ける…</option>}
          </select>
        </label>
        {/* 担当を自分に戻す(#823)。前はコメントの欄にあったが、文を送る事と関わりが無いので、担当の隣に置く(#1792) */}
        {takeBackOn && (
          <button type="button" className="btn small take-back-btn" onClick={() => changeAssignee({ type: "human", id: "" })} title="担当を自分に戻します(数秒は取り消せます)">
            自分の担当に戻す
          </button>
        )}
        {send?.waiting.map((w) => (
          <span key={w.ai} className="reply-wait">
            {w.name}の返事待ち
          </span>
        ))}
        {/* AI のモデルと effort(#1061)。AI の担当の時だけ出す。決めると、受けた AI がその設定で作業用の子の会話を立てる */}
        {form.assigneeType === "ai" && (
          <>
            <label className="meta-chip ai-run-chip" title="この依頼で使う AI のモデル。指定なしは、受けた AI の設定のまま">
              <select value={form.aiModel} onChange={set("aiModel")} aria-label="AI のモデル">
                <option value="">モデル: 指定なし</option>
                {AI_MODELS.map((m) => (
                  <option key={m} value={m}>
                    モデル: {AI_MODEL_LABELS[m]}
                  </option>
                ))}
              </select>
            </label>
            <label className="meta-chip ai-run-chip" title="この依頼で使う effort。上げると、時間も使用量も増えます">
              <select value={form.aiEffort} onChange={set("aiEffort")} aria-label="AI の effort">
                <option value="">effort: 指定なし</option>
                {AI_EFFORTS.map((e) => (
                  <option key={e} value={e}>
                    effort: {e}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
      </div>
      {assigneeAsk && (
        <div className="assignee-confirm" role="alertdialog" aria-label="担当の付け替え">
          <span>
            担当を「{assigneeName(assigneeAsk)}」に変えますか{assigneeAsk.type === "ai" && form.assigneeType === "human" ? "(AIへの委任になります)" : ""}
          </span>
          <span className="assignee-confirm-actions">
            <button type="button" className="btn small primary" onClick={() => changeAssignee(assigneeAsk)}>
              変える
            </button>
            <button type="button" className="btn small" onClick={() => setAssigneeAsk(null)}>
              やめる
            </button>
          </span>
        </div>
      )}
      {/* AIへ渡す時の完了の定義は、折りたたまずに常に見せる(AIへの発注と報告を判断する材料なので) */}
      {(form.assigneeType === "ai" || form.acceptance.trim()) && (
        <div className="form-grid ai-fields">
          <label>受け入れ条件</label>
          {/* 書いていない時は、説明と同じ書式で読む(#806。AIは条件を箇条書きやチェック欄で書く)。押すと書く欄に戻る */}
          {editingAcc || !form.acceptance.trim() ? (
            <AutoTextarea
              value={form.acceptance}
              onChange={set("acceptance")}
              placeholder="AI がこのタスクを完了と判断できる条件"
              minHeight={56}
              autoFocus={editingAcc}
              onFocus={() => setEditingAcc(true)}
              onBlur={() => setEditingAcc(false)}
            />
          ) : (
            <div
              className="acc-render"
              title="クリックで編集"
              onClick={(e) => {
                if ((e.target as HTMLElement).closest("a")) return;
                if ((e.target as HTMLElement).closest(".code-block")) return;
                if (window.getSelection()?.toString()) return;
                setEditingAcc(true);
              }}
            >
              <CommentBody text={form.acceptance} />
            </div>
          )}
        </div>
      )}
      <details className="more-fields" open={moreOpen} onToggle={(e) => setMoreOpen(e.currentTarget.open)}>
        <summary>その他(タグ・見積り・繰り返し)</summary>
        <div className="form-grid">
          <label>タグ(カンマ区切り)</label>
          <input value={form.tags} onChange={set("tags")} placeholder="dev, home" />
          <label>見積り(分)</label>
          <input type="number" value={form.estimateMin} onChange={set("estimateMin")} />
          <label>繰り返し</label>
          {/* 曜日指定・第N◯曜日・間隔も選べる(#473) */}
          <RecurPicker value={form.recur} onChange={(v) => setField("recur", v)} baseDate={form.scheduledDate || form.dueDate || todayLocal()} />
          {/* 判断待ちの「質問: …」は質問から決まるので編集させない(上の質問カードで答える) */}
          {task.status === "todo" && isWaitingOn(task) && (
            <>
              <label>何を待っているか</label>
              <input
                value={form.waitingFor}
                onChange={set("waitingFor")}
                placeholder="誰の・何待ちか"
              />
            </>
          )}
        </div>
      </details>
      {/* もの・こと・人(#893)。タスクを暮らしの項目に結び付ける。人間の暮らしの物だけ(仕事は対象外) */}
      {task.project !== "company" && <TaskItemLink taskId={task.id} />}
      <div className="links-list">
        <div className="section-heading">関連資料({linkLines.length})</div>
        {linkLines.map((link, li) => {
          // 説明を付けた行は「[説明](パス/URL)」で持つ。説明を上に、パス/URL を下に出す(#480)
          const { label, target } = parseLink(link);
          const saveLabel = (text: string) => {
            setLabeling(null);
            const next = formatLink(text, target);
            if (next !== link) setField("links", linkLines.map((l, i) => (i === li ? next : l)).join("\n"));
          };
          return (
            <div key={`${link}-${li}`} className="link-item">
              <CopyButton text={target} title="パス/URLをコピー" />
              <div className="link-body">
                {labeling?.index === li ? (
                  <input
                    className="link-label-input"
                    value={labeling.text}
                    autoFocus
                    aria-label="資料の説明"
                    placeholder="何の資料か(例: 見積書の控え)"
                    onChange={(e) => setLabeling({ index: li, text: e.target.value })}
                    onBlur={() => saveLabel(labeling.text)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) saveLabel(labeling.text);
                      if (e.key === "Escape") setLabeling(null);
                    }}
                  />
                ) : (
                  label && <span className="link-label">{label}</span>
                )}
                {/^https?:\/\//.test(target) ? (
                  <ExternalLink href={target} className="link-text" copy={false}>
                    {target}
                  </ExternalLink>
                ) : (
                  <span className="link-text">{target}</span>
                )}
              </div>
              <button
                className="link-edit"
                title={label ? "説明を直す" : "説明を付ける"}
                aria-label={label ? "説明を直す" : "説明を付ける"}
                onClick={() => setLabeling({ index: li, text: label ?? "" })}
              >
                ✎
              </button>
              <button
                className="link-remove"
                title="この資料を外す"
                onClick={() =>
                  setField("links", linkLines.filter((_, i) => i !== li).join("\n"))
                }
              >
                ×
              </button>
            </div>
          );
        })}
        {/* 足す時に説明も書ける(任意)。どちらの欄で Enter を押しても足す */}
        <div className="link-add-row">
          <input
            className="link-add"
            value={newLink}
            onChange={(e) => setNewLink(e.target.value)}
            placeholder="+ パス/URLを追加(Enter)"
            aria-label="足す資料のパス/URL"
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) addLink();
            }}
          />
          <input
            className="link-add-label"
            value={newLinkLabel}
            onChange={(e) => setNewLinkLabel(e.target.value)}
            placeholder="説明(任意)"
            aria-label="足す資料の説明"
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) addLink();
            }}
          />
        </div>
      </div>
      {task && (prep.length > 0 || canAskPrep(task, prep)) && (
        <div className="prep">
          <div className="section-heading">下調べ</div>
          {prep.map((p) => (
            <div key={p.id} className="prep-item">
              <div className="prep-head">
                <button type="button" className="subtask-open" title="下調べのタスクを開く" onClick={() => openTask(p.id)}>
                  #{p.seq}
                </button>
                {/* 報告しても作業中のまま、下調べの番号から「完了にする」を選ぶ(#459) */}
                <span className="prep-state">
                  {p.report ? (CLOSED_PREP.includes(p.status) ? "AIの報告" : "報告待ち") : CLOSED_PREP.includes(p.status) ? "報告なしで閉じた" : "AIが下調べ中"}
                </span>
              </div>
              {p.report && (
                <div className="prep-report">
                  <CommentBody text={p.report.replace(/^✅ 完了報告\n/, "")} />
                </div>
              )}
            </div>
          ))}
          {canAskPrep(task, prep) &&
            (prepOpen ? (
              <PrepForm
                taskId={task.id}
                defaultAi={task.assigneeType === "ai" ? (task.assigneeId ?? "") : ""}
                movesToMe={task.assigneeType === "ai"}
                hasDate={!!task.scheduledDate}
                onDone={() => {
                  setPrepOpen(false);
                  load(false);
                }}
                onCancel={() => setPrepOpen(false)}
              />
            ) : (
              <button type="button" className="btn prep-open" onClick={() => setPrepOpen(true)}>
                先に下調べを頼む
              </button>
            ))}
        </div>
      )}
      <div className="subtasks">
        <div className="section-heading">サブタスク({children.length})</div>
        {applyQueued(children).map((child) => (
          <div key={child.id} className={`subtask-row ${child.status === "done" ? "done" : ""}`}>
            <button
              className={`check ${child.status === "done" ? "checked" : ""}`}
              aria-label="サブタスク完了"
              onClick={() => toggleChild(child)}
            >
              <svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 8.5 6.5 12 13 4.5" />
              </svg>
            </button>
            {child.seq !== null && <span className="task-id">#{child.seq}</span>}
            <button
              className="subtask-title subtask-open"
              title="サブタスクを開く"
              // 別ページに飛ぶと、戻った時に親のモーダルが消える。モーダルを入れ替えて開く
              onClick={() => openTask(child.id, child)}
            >
              {child.title}
            </button>
          </div>
        ))}
        <div className="subtask-add">
          <input
            value={subtaskTitle}
            onChange={(e) => setSubtaskTitle(e.target.value)}
            placeholder="+ サブタスクを追加(Enter)"
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) addSubtask();
            }}
          />
          {subtaskNotice && (
            <div className="question-notice" role="status">
              {subtaskNotice}{" "}
              {/* Enter でしか押し直せず、やめる手段も無かった */}
              {subtaskKey.current ? (
                <>
                  <button className="btn" onClick={() => void addSubtask(subtaskKey.current?.title)}>
                    もう一度追加
                  </button>{" "}
                  <button className="btn ghost" onClick={() => void dropSubtaskRecord()}>
                    やめる
                  </button>
                </>
              ) : (
                // 前の追加が届いていた時は、欄の直した題名を追加するボタンを置く(押す先が無かった)
                subtaskTitle.trim() && (
                  <button className="btn" onClick={() => void addSubtask()}>
                    追加する
                  </button>
                )
              )}
            </div>
          )}
        </div>
      </div>
      <DepsSection taskId={id} deps={deps} onChanged={() => void load(false)} />
      {task && <PhotoSection task={task} />}
      </div>
      <div className="detail-side">
      <div className="activity">
        <div className="section-heading">
          コメント({comments === null ? "…" : comments.length})
        </div>
        {/* 入力中も流れの中に置き、フォーカス時にキーボードの上へスクロールする(TaskModal)。
            画面下に固定すると、iOS ではキーボードの高さの計測がずれ、浮いた入力補助バーにも隠れる */}
        <div
          className={`comment-box ${commentFolded ? "folded" : ""}${dropping ? " dropping" : ""}`}
          onFocus={() => setWriting(true)}
          // PC では、ファイルをこの欄へ引いて落としても添えられる(#1794)
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes("Files")) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
            setDropping(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false);
          }}
          onDrop={(e) => {
            setDropping(false);
            if (!e.dataTransfer.types.includes("Files")) return;
            e.preventDefault();
            setWriting(true);
            attach([...e.dataTransfer.files]);
          }}
        >
          <div className="md-edit">
          {commentPreview ? (
            // 送る前の見た目(#806 の D)。送るのは書いた文のまま
            <div className="md-preview" aria-label="送る前の見た目">
              {comment.trim() ? <CommentBody text={comment} /> : <p className="md-preview-empty">まだ何も書いていません</p>}
            </div>
          ) : (
          <AutoTextarea
            ref={commentRef}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            readOnly={locked}
            // 画面のコピー(スクショ)をそのまま貼ると、写真として添える(#713)
            onPaste={(e) => {
              if (locked) return;
              const copied = clipboardFiles(e.clipboardData);
              if (!copied.length) return pastePhotos(e, picks);
              // フォルダでコピーした PDF など(#1794)。名前だけが文として入らないように、添える方を取る
              e.preventDefault();
              attach([...e.clipboardData.files]);
            }}
            placeholder={commentFolded ? "コメントを書く…" : "コメントを追加…(**太字** `code` ```ブロック``` - 箇条書き / 画像・ファイルは貼り付けで添える / Ctrl+Enterで送信)"}
            minHeight={commentFolded ? 36 : 60}
            onKeyDown={(e) => {
              // Ctrl/Cmd+Enterで送信(IME変換確定は除外)。Enter単独は改行
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
                e.preventDefault();
                postComment();
              }
            }}
          />
          )}
          <MdToolbar
            target={commentRef}
            value={comment}
            onChange={setComment}
            locked={locked}
            preview={commentPreview}
            onPreview={(on) => {
              setCommentPreview(on);
              // 「書く」に戻したら、続けて打てるように書く欄へ戻す
              if (!on) requestAnimationFrame(() => commentRef.current?.focus());
            }}
          />
          </div>
          <PhotoThumbs picks={picks} locked={locked} />
          <FilePickList files={filePicks} locked={locked} />
          {locked && !posting && (
            <p className="file-note" role="status">
              前に押した分を送っています(写真やファイルを添えた物)。終わると、下のコメントに出ます
            </p>
          )}
          {postError && <div className="question-notice">{postError}</div>}
          {/* だれに書くか(#1792)。人間が選ぶのは、この2つだけにする。担当や完了がどう変わるかは、下の1行に出す */}
          <div className="send-kind" role="radiogroup" aria-label="だれに書くか">
            {how !== "closed" && (
              <label>
                <input type="radio" name={`send-${id}`} checked={!memoOn} disabled={locked} onChange={() => setSendMode("ai")} />
                AI に送る
              </label>
            )}
            <label className="memo">
              <input type="radio" name={`send-${id}`} checked={memoOn} disabled={locked} onChange={() => setSendMode("memo")} />
              自分用の覚え書き
            </label>
          </div>
          {!memoOn && (
            <div className="send-to">
              <span>送り先</span>
              {picksTo(how, holder) ? (
                <select value={sendAi} disabled={locked} onChange={(e) => setToPick(e.target.value)} aria-label="送り先の AI">
                  {aiChoices(aiSessions, sendAi).map((sid) => (
                    <option key={sid} value={sid}>
                      {aiOptionLabel(sid)}
                    </option>
                  ))}
                </select>
              ) : (
                <b>{aiName(sendAi)}</b>
              )}
            </div>
          )}
          <p className="send-note" role="note">
            {memoOn ? memoLine(how) : sendLine(how, aiName(sendAi), aiName(holder ?? form.assigneeId))}
            {/* 質問が2件以上なら、送る前に回答先を出す(送った後のトーストで初めて分かった) */}
            {!memoOn && how === "question" && commentTarget && (
              <>「{commentTarget.text.length > 20 ? `${commentTarget.text.slice(0, 20)}…` : commentTarget.text}」への答えになります。</>
            )}
          </p>
          <div className="comment-actions">
            <span className="comment-photo">
              <PhotoButton picks={picks} disabled={locked} label="コメントに写真を添える" />
              <FileButton files={filePicks} disabled={locked} onImages={(images) => void picks.add(images)} label="コメントにファイルを添える(PDF・動画・zip など)" />
            </span>
            <span className="comment-hint">Ctrl+Enterで送信</span>
            <button
              className={`btn send-btn${memoOn ? "" : " primary"}`}
              onClick={() => void postComment()}
              disabled={posting || locked || picks.busy || picks.over || !!filePicks.over || filePicks.busy || (!comment.trim() && !attached)}
            >
              {posting || locked ? (sending?.ratio == null ? "送信中…" : `送信中… ${sending.ratio}%`) : memoOn ? "覚え書きを残す" : "送る"}
            </button>
          </div>
        </div>
        {/* 読む所(コメントの並びと変更履歴)。広い画面では、ここだけを送る。
            上の書く欄は留まり、AI の長い回答を読み進めながら書ける(#664) */}
        <div className="activity-scroll">
        {/* 答え待ちの報告・質問(#1758)。コメントの一番新しい所に、全文を1回だけ出す。返事は、PC ではこの欄の下の端に留める */}
        {asking && askPlace !== "sheet" && (
          <div className="ask-here" ref={askRef}>
            <DockRootContext.Provider value={sideDock}>{askBody}</DockRootContext.Provider>
          </div>
        )}
        {comments === null ? (
          <div className="activity-item">{loadFailed ? "オフラインのため未取得です(接続すると読み込みます)" : "読み込み中…"}</div>
        ) : (
          <div className="comments">
            {comments
              .slice(0, commentLimit)
              .map((item) => {
                const who = actorInfo(item.actor, secretary);
                const text = commentText(item);
                const full = askedOf({ text, at: item.createdAt }, asked);
                // 答え待ちの報告は、上(スマホの窓では面)に全文がある。同じ全文を2回出さない(#1758)
                if (asking === "report" && item.id === reported?.id) {
                  if (askPlace !== "sheet" && item === comments[0]) return null;
                  return (
                    <div key={item.id} className="comment-card ai ask-place">
                      <span className={`actor-badge ${who.kind}`}>{who.label}</span>
                      <span className="comment-time">{relativeTime(item.createdAt)}</span>
                      <span>{askPlace === "sheet" ? "報告は、画面の下の「報告を読む」で開きます" : "この時の報告は、この欄の一番上にあります"}</span>
                    </div>
                  );
                }
                // 「読みました」の印(#1792)。返事ではないので、1行だけ小さく出す
                if (commentKind(item) === "read") {
                  return (
                    <div key={item.id} className="read-mark">
                      {who.label}が読みました <span className="comment-time">{relativeTime(item.createdAt)}</span>
                    </div>
                  );
                }
                const memo = item.action === "memo";
                return (
                  <div key={item.id} className={`comment-card ${who.kind}${memo ? " memo" : ""}`}>
                    <div className="comment-head">
                      <span className={`actor-badge ${who.kind}`}>{who.label}</span>
                      {memo && <span className="memo-mark">自分用の覚え書き</span>}
                      <span className="comment-time" title={new Date(item.createdAt).toLocaleString("ja-JP")}>
                        {relativeTime(item.createdAt)}
                      </span>
                      {commentTo(item) && <span className="comment-to">{actorInfo(`ai:${commentTo(item)}`, secretary).label} あて</span>}
                      {send?.waiting.some((w) => w.at === item.createdAt) && item.actor === "human" && !memo && <span className="reply-wait">返事待ち</span>}
                      <CopyButton text={text} title="コメントをコピー" />
                    </div>
                    {full ? <AskedComment text={text} q={full} /> : <CommentBody text={filesOf(text, files).length ? withoutFileNote(text) : text} />}
                    <CommentFiles text={text} files={files} />
                  </div>
                );
              })}
            {comments.length > commentLimit && (
              <button className="ghost-btn" onClick={() => setCommentLimit((v) => v + 50)}>
                さらに表示(残り
                {comments.length - commentLimit}件)
              </button>
            )}
          </div>
        )}
        <details className="history-fold">
          <summary>
            変更履歴({activity === null ? "…" : activity.filter((a) => !isSpoken(a)).length})
          </summary>
          {activity
            ?.filter((a) => !isSpoken(a))
            .slice(0, historyLimit)
            .map((item) => {
              const who = actorInfo(item.actor, secretary);
              return (
                <div key={item.id} className="activity-item">
                  <span className={`actor-badge ${who.kind}`}>{who.label}</span>{" "}
                  {ACTION_LABELS[item.action] ?? item.action}
                  {describeActivity(item) && <> — {describeActivity(item)}</>}{" "}
                  <span className="comment-time">{relativeTime(item.createdAt)}</span>
                </div>
              );
            })}
          {(activity?.filter((a) => !isSpoken(a)).length ?? 0) > historyLimit && (
            <button className="ghost-btn" onClick={() => setHistoryLimit((v) => v + 100)}>
              さらに表示
            </button>
          )}
        </details>
        </div>
        {/* PC の返事の置き場(#1758)。全文とコメントをどこまで送っても、答え待ちの物がここに見える */}
        {asking && askPlace === "side" && <div className="side-dock" ref={setSideDock} />}
      </div>
      </div>
      <div className="danger-zone">
        <button className="btn danger" onClick={remove}>
          このタスクを削除
        </button>
      </div>
    </div>
  );
}

/** 送信待ちの編集を重ねた値(開き直した詳細で、編集が消えたように見せない) */
function withQueued(t: ApiTask, id: string): ApiTask {
  const queued = readQueue()
    // 取り消しの印が付いた物は重ねない(取り消した完了が、詳細では完了に見えていた)
    .filter((q) => q.id === id && !q.kind && !q.patch.revert && !q.undo)
    .reduce<Record<string, unknown>>((acc, q) => ({ ...acc, ...q.patch }), {});
  return { ...t, ...(queued as Partial<ApiTask>) };
}

/** 一覧の保存済みの結果(todo:cache:)から、同じタスクを探す(圏外で詳細を開いた時の仮の表示) */
function cachedTask(id: string): ApiTask | null {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith("todo:cache:")) continue;
      const list = JSON.parse(localStorage.getItem(key) ?? "[]") as ApiTask[];
      const hit = list.find((t) => t.id === id);
      if (hit) return hit;
    }
  } catch {
    // 読めなければ仮の表示はしない
  }
  return null;
}

interface OpenQuestion {
  id: number;
  taskId: string;
  askedBy: string;
  text: string;
  options: string[];
  /** AI が添えた型(#807) */
  hint?: QuestionHintData;
  /** AI の案(#1338)。勧める選択肢の文と、なぜ勧めるかの1行 */
  aiPick?: string | null;
  aiPickReason?: string | null;
  /** 本人だけ(#1336)。クローンと秘書長が答えない質問 */
  humanOnly?: boolean;
  /** クローンの答えの下書き(#1261 の段2) */
  draft?: CloneDraftData;
  createdAt?: string;
}

/** タスク詳細の中で答える質問カード。選択肢は2回押しで確定(質問箱と同じ。回答は取り消せない) */
function QuestionCards({
  taskId,
  onAnswered,
  onAnsweredElsewhere,
  onArchived,
  onList,
  answeredViaComment,
}: {
  taskId: string;
  onAnswered: () => void;
  onAnsweredElsewhere: () => void;
  onArchived?: (withdrawnOthers: number) => void;
  /** 未回答の質問の一覧(コメント欄の回答先を、送る前に見せるため) */
  onList?: (list: OpenQuestion[]) => void;
  /** コメント欄で答えた質問。すぐ読み直し、「別の所で回答」とは言わない(答えたカードが15秒ほど残っていた) */
  answeredViaComment?: { id: number; n: number } | null;
}) {
  const [list, setList] = useState<OpenQuestion[] | null>(null);
  const [picked, setPicked] = useState<{ id: number; i: number } | null>(null);
  // 書きかけは端末に控える(#1758)。面や窓を閉じても残る
  const [text, setText] = useDraft(list?.length ? `todo:draft:answer:${list[0].id}` : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // クローンの下書き(#1261)の「直して送る」で書く欄に入れた時の、質問と下書きの番号(送る時に添え、直したかを数える)
  const [cloneFrom, setCloneFrom] = useState<{ qid: number; id: number } | null>(null);
  // 表示中の質問と、ここで回答した質問。別の所(ベル・他の端末)で回答されて消えた時だけ知らせる
  const shown = useRef<Set<number>>(new Set());
  const answeredHere = useRef<Set<number>>(new Set());
  // 応答が返らなかった回答。押し直して「回答済み」と言われたら、自分の回答が届いていたと伝える
  const timedOut = useRef<Set<number>>(new Set());

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/questions?task=${encodeURIComponent(taskId)}`);
      if (!res.ok) return;
      const mine = (await res.json()).questions as OpenQuestion[];
      const now = new Set(mine.map((q) => q.id));
      const goneAll = [...shown.current].filter((id) => !now.has(id) && !answeredHere.current.has(id));
      // 応答が返らなかった回答が届いていた物は「別の所」でなく、自分の回答として扱う
      const mineArrived = goneAll.filter((id) => timedOut.current.has(id));
      const gone = goneAll.filter((id) => !timedOut.current.has(id));
      shown.current = now;
      setList(mine);
      onList?.(mine);
      if (mineArrived.length > 0) {
        for (const id of mineArrived) {
          timedOut.current.delete(id);
          answeredHere.current.add(id);
        }
        setPicked(null);
        setText("");
        setError("先ほどの回答が届いていました");
        onAnswered();
      }
      if (gone.length > 0) {
        // 状態チップが「判断待ち」のまま残らないよう、タスクも読み直す
        setPicked(null);
        onAnsweredElsewhere();
        onAnswered();
      }
    } catch {
      setError("オフラインのため質問を読み込めません");
    }
  }, [taskId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!answeredViaComment) return;
    answeredHere.current.add(answeredViaComment.id);
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [answeredViaComment?.n]);
  useEffect(() => {
    load();
  }, [load]);
  // ベルや別の端末で回答されたら消す(開いた時の1回だけだと、回答済みの質問に答えられてしまう)
  usePolling(load);

  const answer = async (q: OpenQuestion, value: string, fromDraft: number | null = null) => {
    if (!value.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetchWithTimeout(`/api/questions/${q.id}/answer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answer: value, ...(fromDraft ? { fromDraft } : {}) }),
      });
      if (!res.ok) {
        const err = String((await res.json().catch(() => null))?.error ?? "回答できませんでした");
        if (err.includes("回答済み") && timedOut.current.has(q.id)) {
          answeredHere.current.add(q.id);
          setError("先ほどの回答が届いていました");
          setText("");
          setPicked(null);
          onAnswered();
          await load();
          return;
        }
        setError(err);
        // 別の所で回答済みなら、タスクの状態も読み直す(判断待ちのまま残さない)
        if (err.includes("回答済み")) onAnswered();
      } else {
        answeredHere.current.add(q.id);
        setText("");
        setPicked(null);
        setCloneFrom(null);
        window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
        // 「Archive する」と答えて片付いた時は、そう知らせて詳細を閉じる(Archive 済みの編集画面が残っていた)
        const data = await res.json().catch(() => null);
        // 秘書の案と違う答えなら、一言の訳を書ける欄を出す(#1439。窓を閉じても、画面の上に残る)
        askDraftReason(data, data?.task?.seq);
        if (data?.task?.status === "archived" && onArchived) {
          onArchived(data?.withdrawnOthers ?? 0);
          return;
        }
        onAnswered();
      }
      await load();
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        timedOut.current.add(q.id);
        setError("応答がありません。届いているかもしれません。もう一度押すと確かめます");
      } else {
        setError("通信できず送れませんでした。入力は残してあります。もう一度押してください");
      }
    } finally {
      setBusy(false);
    }
  };

  if (!list || list.length === 0) return error ? <div className="question-notice">{error}</div> : null;
  /** 一番上の質問の答える所だけを、全文の下の端に留める(#1632)。答えると、次の質問が一番上になる */
  const pinFirst = (q: OpenQuestion, at: number, answerPart: ReactNode) =>
    at === 0 ? (
      <ReplyDock
        openLabel={list.length > 1 ? "上の質問に答える" : "答える"}
        title={list.length > 1 ? `❓ 上の質問への答え(${list.length}件が答え待ち)` : "❓ 質問への答え"}
        named={list.length > 1}
        start="open"
        sizeKey={`${q.id}-${q.draft?.id ?? 0}`}
      >
        {({ closed }) => (closed ? null : answerPart)}
      </ReplyDock>
    ) : (
      answerPart
    );
  return (
    <div className="detail-questions">
      {list.map((q, qi) => {
        // 書いて答える選択肢を選んでいる時(#707)。下の欄に書いた文を、2行目から添えて送る
        const writeIn = picked?.id === q.id && isWriteInOption(q.options[picked.i] ?? "") ? q.options[picked.i] : null;
        return (
        <div key={q.id} className="detail-question">
          <div className="detail-question-head">
            <span>❓ {actorInfo(q.askedBy).label} からの質問</span>
            {q.createdAt && <span className="comment-time">{relativeTime(q.createdAt)}</span>}
            <CopyButton text={q.text} title="質問をコピー" />
          </div>
          <div className="question-text">
            {/* 質問の文も、コメントと同じ書式で読む(#806。AIは手順や比べる物を箇条書きや表で書く) */}
            <CommentBody text={q.text} />
          </div>
          <QuestionHint hint={q.hint} />
          <HumanOnlyLine on={q.humanOnly} />
          <AiPickLine pick={q.aiPick} reason={q.aiPickReason} />
          {pinFirst(q, qi, (
          <>
          {q.draft && (
            <CloneDraft
              draft={q.draft}
              busy={busy}
              onSend={() => void answer(q, q.draft!.answer ?? "", q.draft!.id)}
              onEdit={() => {
                setText(draftEditText(q.draft!) ?? "");
                setCloneFrom({ qid: q.id, id: q.draft!.id });
                setPicked(null);
                document.getElementById(`question-free-${q.id}`)?.focus();
              }}
            />
          )}
          {q.options.length > 0 && (
            <div className="question-options">
              {q.options.map((opt, i) => {
                const on = picked?.id === q.id && picked.i === i;
                const write = isWriteInOption(opt);
                return (
                  <button
                    key={i}
                    className={`question-option ${on ? "selected" : ""} ${on && write ? "writein-picked" : ""}`}
                    disabled={busy}
                    onClick={() => {
                      if (on) return answer(q, write ? withWrittenText(opt, text) : opt);
                      setPicked({ id: q.id, i });
                      // 書いて答える選択肢は、押したら下の欄へ移る(#707)
                      if (write) document.getElementById(`question-free-${q.id}`)?.focus();
                    }}
                  >
                    {opt}
                    <AiPickMark on={!!q.aiPickReason && q.aiPick === opt} />
                    {on && (
                      <span className={`option-confirm ${write ? "writein" : ""}`}>
                        {write ? "下の欄に書いて送る。書かずに送る時は、もう一度押す" : "もう一度押して確定"}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
          <form
            className="question-free"
            onSubmit={(e) => {
              e.preventDefault();
              answer(q, writeIn ? withWrittenText(writeIn, text) : text, !writeIn && cloneFrom?.qid === q.id ? cloneFrom.id : null);
            }}
          >
            <input
              id={`question-free-${q.id}`}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={writeIn ? `「${writeIn}」の中身を書く…` : q.options.length ? "または自由に回答…" : "回答を入力…"}
              enterKeyHint="send"
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault();
              }}
            />
            <button className="btn primary" type="submit" disabled={busy || (!text.trim() && !writeIn)}>
              送る
            </button>
          </form>
          </>
          ))}
        </div>
        );
      })}
      {error && <div className="question-notice">{error}</div>}
    </div>
  );
}

/** 最新の報告。文のほかに「決める事」と「決まった事」も読む(#1625・#1744)。履歴は新しい順 */
function latestReport(activity: ApiActivity[] | null): { id: number; text: string; at: string; detail: Record<string, unknown> } | null {
  for (const a of activity ?? []) {
    if (a.action !== "comment") continue;
    try {
      const d = a.detail ? (JSON.parse(a.detail) as Record<string, unknown>) : {};
      if (d.kind === "report") return { id: a.id, text: String(d.text ?? ""), at: a.createdAt, detail: d };
    } catch {
      // 読めない行は飛ばす
    }
  }
  return null;
}

/** AIの要約・現状の行。番号には、報告や説明と同じに、今の題名と状態を添える(#1753) */
function DigestLines({ text }: { text: string }) {
  const seen = newRefSeen();
  return text.split("\n").map((l, i) => (
    <span key={i} className="ai-digest-line">
      {refNodes(l, seen)}
    </span>
  ));
}

/** 直近の報告への判断(approve / reject / withdraw / undo …)。履歴は新しい順 */
function latestReview(activity: ApiActivity[] | null): string | null {
  for (const a of activity ?? []) {
    if (a.action !== "review") continue;
    try {
      return String((a.detail ? (JSON.parse(a.detail) as Record<string, unknown>) : {}).result ?? "") || null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * AIの報告への判断(#268)。AIの画面と同じ選択肢から選ぶ(日課以外は「自分で続ける」も出す。#279)。
 * 完了にする・取り下げる・自分で続けるは数秒だけ取り消せる。続けて依頼するは書いた文がAIに渡る(#271)
 */
function ReportPanel({
  task,
  report,
  at,
  decisions,
  decided,
  purpose,
  tidy,
  lastReview,
  onChanged,
  onApproved,
}: {
  task: ApiTask;
  report: string;
  /** 報告の時刻 */
  at: string | null;
  /** 報告に付いた「決める事」(#1625)と、何のためのタスクかの1行 */
  decisions: Decision[];
  decided: string | null;
  purpose: string | null;
  tidy: TidyView | null;
  lastReview: string | null;
  onChanged: () => void;
  /** 「完了にする」を送れた後に呼ぶ(窓を閉じる。#1370)。ページでは無い */
  onApproved?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [fixing, setFixing] = useState(false);
  // 書きかけは端末に控える(#1758)。面や窓を閉じても残る。新しい報告には、前の書きかけを出さない
  const [text, setText] = useDraft(`todo:draft:reply:${task.id}:${task.reportedAt ?? ""}`);
  // 書きかけが残っている時は、書く欄を出しておく。その時は、開いただけで欄へ移らない
  const asked = useRef(false);
  const kept = !!text;
  useEffect(() => {
    if (kept) setFixing(true);
  }, [kept]);
  const [error, setError] = useState("");
  // クローンの答えの下書き(#1261 の段2)。選ぶ前の報告の時だけ読む
  const [cloneDraft, setCloneDraft] = useState<CloneDraftData | null>(null);
  // 「直して送る」で書く欄に入れた時の、下書きの番号(送る時に添え、直したかを数える)
  const [cloneFrom, setCloneFrom] = useState<number | null>(null);
  // 「決める事」で押して、送る前に待っている間(#1625)
  const [pickHeld, setPickHeld] = useState(false);
  const pending = !task.reviewedAt && isReportPending(task);
  const draftFor = pending ? `${task.id}|${task.reportedAt}` : "";
  const draftNow = useRef(draftFor);
  draftNow.current = draftFor;
  const loadDraft = useCallback(() => {
    if (!draftFor) return;
    void fetchWithTimeout(`/api/clone/drafts?task=${encodeURIComponent(task.id)}`)
      .then((r) => (r.ok ? (r.json() as Promise<{ report: CloneDraftData | null }>) : null))
      .then((d) => {
        // 読めなかった時は、前の物を残す。待つ間に報告が替わっていたら、捨てる
        if (d && draftNow.current === draftFor) setCloneDraft(d.report ?? null);
      })
      .catch(() => {});
  }, [task.id, draftFor]);
  useEffect(() => {
    setCloneDraft(null);
    loadDraft();
  }, [loadDraft]);
  // 秘書の案は、報告の1〜2分後に届く(#1625)。知らせから開いてすぐの窓にも出す
  usePolling(loadDraft);

  if (task.reviewedAt) {
    // 日課の「続けて依頼する」は次の回へ引き継ぎ、この回は判断済みで閉じる。「完了にしました」と出していた(26回目)
    if (lastReview === "reject") {
      return (
        <div className="review-state pending">
          ↩ 続けて依頼しました({relativeTime(task.reviewedAt)})。依頼は次の回に引き継ぎました
        </div>
      );
    }
    const auto = task.reviewedBy === "policy:auto";
    return (
      <>
        <div className="review-state ok">✔ {auto ? "自動で完了" : "完了にしました"}({relativeTime(task.reviewedAt)})</div>
        {/* 先に完了にしても、合流した元のタスクは、ここからまとめて閉じられる(#1743) */}
        <ReportTidy key={`tidy-${task.reportedAt}`} taskId={task.id} title={task.title} tidy={tidy} onChanged={onChanged} />
      </>
    );
  }

  const send = async (body: Record<string, unknown>, keepalive = false) => {
    const res = await fetchWithTimeout(`/api/review/${task.id}`, {
      ...(keepalive ? { keepalive } : {}),
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(jaError(String(data?.error ?? res.status)));
    return data as unknown;
  };
  const refresh = () => {
    onChanged();
    window.dispatchEvent(new CustomEvent(REFRESH_EVENT));
  };
  const decide = async (action: "approve" | "withdraw" | "reject" | "takeover", ok: string, from: { id: number; text?: string } | null = null) => {
    if (busy) return;
    setBusy(true);
    setError("");
    // クローンの下書き(#1261)から選んだ時は、下書きの番号を添える(直して送った時は、書く欄から)
    const fromDraft = from?.id ?? (action === "reject" ? cloneFrom : null);
    const reason = (from?.text ?? text).trim();
    try {
      const data = await send({ ...(action === "reject" ? { action, reason } : { action }), ...(fromDraft ? { fromDraft } : {}) });
      // 秘書の案と違う選び方なら、一言の訳を書ける欄を出す(#1439。完了にして窓が閉じても、画面の上に残る)
      askDraftReason(data, task.seq);
      setText("");
      setFixing(false);
      setCloneFrom(null);
      setCloneDraft(null);
      showToast({
        text: ok,
        ...(action === "reject"
          ? {}
          : {
              action: {
                label: "取り消す",
                run: () => {
                  void send({ action: "undo" })
                    .then(() => showToast({ text: `#${task.seq} を元に戻しました` }))
                    .catch((e) => showToast({ text: `戻せませんでした: ${(e as Error).message}`, tone: "error" }))
                    .finally(refresh);
                },
              },
            }),
      });
      // 完了にした時だけ閉じる(取り下げ・続けて依頼する・自分で続けるは、今までどおり窓に残る)。失敗した時は catch に行き、閉じない
      if (action === "approve" && onApproved) {
        // 窓が閉じると、この指の下は、後ろの画面のボタンになる
        guardLastTap();
        onApproved();
      }
    } catch (e) {
      // 失敗した時も読み直す(他の端末で済んでいた時に、古い表示のまま押し直させない)
      setError(
        e instanceof DOMException && e.name === "AbortError"
          ? "応答がありません。届いているかもしれません。表示が変わらなければもう一度押してください"
          : `送れませんでした: ${(e as Error).message}`
      );
    } finally {
      setBusy(false);
      refresh();
    }
  };

  // 報告の「決める事」を押して返す(#1625)。文はサーバーが報告の選択肢から作る
  const sendPicks = async (s: DecisionSend): Promise<boolean> => {
    setBusy(true);
    setError("");
    try {
      const data = await send({ action: "reject", picks: s.picks, note: s.note, reportedAt: task.reportedAt }, s.leaving);
      askDraftReason(data, task.seq);
      setCloneDraft(null);
      showToast({ text: `#${task.seq} に返しました: ${s.words}` });
      return true;
    } catch (e) {
      setError(
        e instanceof DOMException && e.name === "AbortError"
          ? "応答がありません。届いているかもしれません。表示が変わらなければもう一度押してください"
          : `送れませんでした: ${(e as Error).message}`
      );
      return false;
    } finally {
      setBusy(false);
      refresh();
    }
  };

  return (
    <div className="detail-questions">
      <div className="detail-question report">
        <PurposeLine text={purpose} />
        <DecidedLine text={decided} />
        <div className="detail-question-head">
          <span>📦 {actorInfo(task.reportedBy ?? task.completedBy ?? "").label} からの報告。完了にするか選んでください(選ぶまで作業中のまま)</span>
          {at && <span className="comment-time">{relativeTime(at)}</span>}
          {report && <CopyButton text={report} title="報告をコピー" />}
        </div>
        {/* 全文を、いつも最後まで出す(#1639)。返事は下の端に留まるので、読み終えた所で押せる */}
        {report && (
          <div className="question-text">
            <CommentBody text={report} />
          </div>
        )}
        <ReportTidy key={`tidy-${task.reportedAt}`} taskId={task.id} title={task.title} tidy={tidy} onChanged={onChanged} />
        {/* 返事は、全文の下の端に留める(#1632・#1758)。読み進めてもいつも押せる */}
        <ReplyDock
          openLabel={decisions.length > 0 ? "選ぶ" : "ほか"}
          title={decisions.length > 0 ? `📦 報告への返事(決める事 ${decisions.length}つ)` : "📦 報告への返事"}
          start="closed"
          fold={decisions.length > 0}
          sizeKey={`${task.reportedAt}-${decisions.length}`}
        >
          {({ closed, expand }) => (
          <>
        {decisions.length > 0 && <DecisionPicks key={task.reportedAt ?? ""} task={task} decisions={decisions} draft={cloneDraft} quick={closed} busy={busy} onSend={sendPicks} onHeld={setPickHeld} />}
        {!pickHeld && (
        <>
        {!closed && cloneDraft?.kind === "report" && !cloneDraft.picks && (
          <CloneDraft
            draft={cloneDraft}
            busy={busy}
            onSend={() => {
              const d = cloneDraft;
              if (d.action === "approve") void decide("approve", `#${task.seq} を完了にしました`, { id: d.id });
              else if (d.action === "withdraw") void decide("withdraw", `#${task.seq} を取り下げました`, { id: d.id });
              else if (d.action === "reject") void decide("reject", `#${task.seq} を続けて依頼しました。次のAIセッションに渡ります`, { id: d.id, text: d.rejectText ?? "" });
            }}
            onEdit={
              cloneDraft.action === "reject"
                ? () => {
                    setText(draftEditText(cloneDraft) ?? "");
                    setCloneFrom(cloneDraft.id);
                    setFixing(true);
                  }
                : undefined
            }
          />
        )}
        {/* 畳んでいる時は、よく押す2つだけを出す。決める事のある報告では、上の「送る」だけにする */}
        {!(closed && decisions.length > 0) && (
        <div className="question-options report-actions">
          <button className="question-option" disabled={busy} onClick={() => decide("approve", `#${task.seq} を完了にしました`)}>
            完了にする
          </button>
          <button className={`question-option ${fixing ? "selected" : ""}`} disabled={busy}
            onClick={() => {
              // 畳んでいる時は、書く欄を出すために開く
              asked.current = true;
              setFixing(closed || !fixing);
              if (closed) expand();
            }}
          >
            続けて依頼する
          </button>
          {!closed && (
          <>
          {/* 人の分が残る時は、開いたまま自分の Todo にする(#279)。日課の次の回は完了にした時にできるので、日課にも出す(#459) */}
          <button className="question-option" disabled={busy} onClick={() => decide("takeover", `#${task.seq} を自分の Todo に戻しました`)}>
            自分で続ける
          </button>
          <button className="question-option" disabled={busy} onClick={() => decide("withdraw", `#${task.seq} を取り下げました`)}>
            取り下げる
          </button>
          </>
          )}
        </div>
        )}
        {!closed && fixing && (
          <form
            className="question-free"
            onSubmit={(e) => {
              e.preventDefault();
              if (text.trim()) decide("reject", `#${task.seq} を続けて依頼しました。次のAIセッションに渡ります`);
            }}
          >
            <input
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="続けて頼むこと(次のAIセッションに全文が渡ります)"
              enterKeyHint="send"
              autoFocus={asked.current}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault();
              }}
            />
            <button className="btn primary" type="submit" disabled={busy || !text.trim()}>
              送る
            </button>
          </form>
        )}
        </>
        )}
        {error && <div className="question-notice">{error}</div>}
          </>
          )}
        </ReplyDock>
      </div>
    </div>
  );
}

/** ref と同じ形で、値を端末(localStorage)に残す。保存できない時は何もしない */
function persistedRef<T>(key: string): { current: T | null } {
  return {
    get current(): T | null {
      try {
        const raw = localStorage.getItem(key);
        return raw ? (JSON.parse(raw) as T) : null;
      } catch {
        return null;
      }
    },
    set current(v: T | null) {
      try {
        if (v === null || v === false) localStorage.removeItem(key);
        else localStorage.setItem(key, JSON.stringify(v));
      } catch {
        // 保存できない端末では、この画面を開いている間だけ覚える物にはならない(照合せずに送る)
      }
    },
  };
}

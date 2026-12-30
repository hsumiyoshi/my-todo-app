import { aiDisplayName } from "@/lib/aiName";
import { penOf } from "@/lib/pen";
import type { Talk } from "@/lib/talk";
// クライアント側で使う API レスポンスの型(lib/ はサーバー専用のため別定義)
/** 今日の準備(#1478)。下調べ(#458)の子タスクの様子。決まりは lib/todayMarkRules.ts の prepState */
export interface TodayPrep {
  id: string;
  seq: number | null;
  state: "asked" | "working" | "asking" | "ready" | "received" | "dropped";
  ai: string | null;
}

export interface ApiTask {
  id: string;
  seq: number | null;
  title: string;
  description: string | null;
  status: string;
  dueDate: string | null;
  scheduledDate: string | null;
  timeBlockStart: string | null;
  timeBlockEnd: string | null;
  estimateMin: number | null;
  actualMin: number | null;
  project: string | null;
  tags: string[];
  priority: number | null;
  parentId: string | null;
  acceptance: string | null;
  links: string[];
  assigneeType: string;
  assigneeId: string | null;
  waitingFor: string | null;
  sortOrder: number | null;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  completedBy: string | null;
  reviewedAt: string | null;
  reviewedBy: string | null;
  /** AIの報告(#459)。作業中でこの欄があれば報告待ち(人間が選ぶまで作業中のまま) */
  reportedAt?: string | null;
  reportedBy?: string | null;
  claimedBy: string | null;
  claimedAt: string | null;
  recur?: string | null;
  recurFrom?: string | null;
  /** AIが保つ要約・現状(最大3行) */
  aiDigest?: string | null;
  aiDigestAt?: string | null;
  /** タスクのしおり(#1122 の B) */
  resumeNote?: string | null;
  resumeNoteAt?: string | null;
  resumeNoteBy?: string | null;
  /** 最後に動いた(#1831)。人間か AI が中身を変えた時刻・だれが・何を(lib/moved.ts) */
  movedAt?: string | null;
  movedBy?: string | null;
  movedWhat?: string | null;
  /** 手順(#666)。人間がやる動作を、やる順に。無い時は空か、欄が無い */
  steps?: string[];
  /** ピン留め(#705)。人間が一時の作業台に置いた時刻。完了・Archive の間は効かない */
  pinnedAt?: string | null;
  /** 今日やる(#1477)。旗の日・付けた時刻・その日の番号。前の日の旗は無い物として扱う(lib/todayMarkRules.ts) */
  todayOn?: string | null;
  todayAt?: string | null;
  todayNo?: number | null;
  /** 旗を付けた者(#1783)。auto は、毎日の物に自動で立てた旗 */
  todayBy?: string | null;
  /** 今日やりたい事(#1478)。旗の日だけ効く */
  todayNote?: string | null;
  /** 今日の現況(#1531)。今どこまで進んだかの1行と、書いた人・時刻。旗の日に、その日に書いた物だけ効く */
  todayStatus?: string | null;
  todayStatusAt?: string | null;
  todayStatusBy?: string | null;
  /** 完了した後のやり取り(#1816)の途中だけある、元の完了の控え(lib/talk.ts) */
  talk?: Talk | null;
  /** 何のためのタスクか(#1625)。AI が報告・質問と一緒に書く1行 */
  purpose?: string | null;
  /** 今日やるの一覧(/api/today)だけが付ける、今日の準備(下調べの子タスク)の様子 */
  todayPrep?: TodayPrep | null;
  /** 今日やるの一覧(/api/today)だけが付ける、分野(テーマ)の id(#1483)。決まらない物は null */
  todayTheme?: string | null;
  /** 期間の印(#737)。予定日を始まり、締切を終わりにする */
  span?: boolean;
  /** AI のモデルと effort(#1061。lib/aiRun.ts)。無い時は受けた AI の設定のまま */
  aiModel?: string | null;
  aiEffort?: string | null;
  /** 終わっていない前提の番号(一覧の取得で、前提がある物にだけ付く) */
  blockedBy?: number[];
  /** 相手を待っている日数(#1781)。待っている物だけに付く */
  waitDays?: number;
  /** これの終わりを待っている、終わっていないタスクの数(一覧の取得で、待たせている物にだけ付く。#644) */
  waiting?: number;
  subtaskTotal?: number;
  subtaskDone?: number;
  parentSeq?: number | null;
  parentTitle?: string | null;
  /** 写真の取り込み(#239)から作ったタスクの、元の取り込み */
  sourceTaskId?: string | null;
  sourceSeq?: number | null;
  /** 計画(親)の中で何段目か・全段の数 */
  parentStep?: number;
  parentTotal?: number;
}

export interface ApiActivity {
  id: number;
  taskId: string;
  actor: string;
  action: string;
  detail: string | null;
  createdAt: string;
}

/**
 * サイドバー・一覧の表示順。人が選ぶ置き場だけを並べる(24回目)。
 * 判断待ちはAIの質問で自動で入る状態なので並べない(🔔とホームから行ける)。
 * 他者待ちはステータスをやめ「Todo + 待ち相手」で持つ(lib/place.ts)
 */
export const STATUS_ORDER = ["inbox", "backlog", "todo", "doing", "done", "archived"] as const;

/**
 * サイドバー・パレットで行ける一覧。置き場に「待ち」を足す(#237)。
 * 「待ち」は判断待ちと他者待ちをまとめて出す(lib/place.ts の inPlaceView)。待ちにしたタスクがホームの畳んだ欄に隠れ、探せなかった
 */
/** ピンの列の1件(#705。/api/counts の pins) */
export interface PinnedItem {
  id: string;
  seq: number | null;
  title: string;
  status: string;
  assigneeType: string;
  pinnedAt: string;
}

export const NAV_STATUSES = ["inbox", "backlog", "todo", "doing", "waiting_ext", "done", "archived"] as const;

/** ステータスの選択で大きく並べる4つ。Inbox は今の状態の時だけ、Archive は「片付ける」として下に置く */
export const PICK_STATUSES = ["backlog", "todo", "doing", "done"] as const;

export const STATUS_LABELS: Record<string, string> = {
  inbox: "Inbox",
  backlog: "Backlog",
  todo: "Todo",
  doing: "Doing",
  done: "Done",
  waiting: "判断待ち",
  // 他者待ちはステータスでなく「Todo + 待ち相手」(lib/place.ts)。追加の置き場の選択・履歴と、「待ち」の一覧(判断待ちも出す。#237)で使う
  waiting_ext: "待ち",
  archived: "Archived",
  // 旧体系(履歴表示用)
  next: "Todo",
  in_progress: "Doing",
  someday: "Backlog",
};

/** Linear風のステータスドット色(ダーク/ライト共通で成立する彩度) */
export const STATUS_DOT: Record<string, { color: string; hollow?: boolean; dashed?: boolean }> = {
  inbox: { color: "#9a9ea6", dashed: true },
  backlog: { color: "#9a9ea6", hollow: true },
  todo: { color: "#4a6cf7", hollow: true },
  doing: { color: "#4a6cf7" },
  done: { color: "#2fae5a" },
  waiting: { color: "#c9770a" },
  waiting_ext: { color: "#c9770a", hollow: true },
  archived: { color: "#6d7078" },
};

/** 優先度 P0(緊急)〜P3(低)。null = 未設定 */
/** 優先度の文字色。小さな文字なので、ライト・ダークそれぞれで読める濃さの CSS 変数にする(globals.css) */
export const PRIORITY_COLORS: Record<number, string> = {
  0: "var(--prio-0)",
  1: "var(--prio-1)",
  2: "var(--prio-2)",
  3: "var(--prio-3)",
};

/** 優先度の選択肢の名前。詳細・ホームと一覧の行・スマホの追加で、同じ名前を出す(#1365) */
export const PRIORITY_LABELS: Record<number, string> = { 0: "P0 緊急", 1: "P1 高", 2: "P2 中", 3: "P3 低" };
/** 優先度を外す選択肢の名前 */
export const PRIORITY_NONE_LABEL = "P: なし";

/** 履歴の「更新」に出す項目名。英語のキー名のまま見せない */
export const FIELD_LABELS: Record<string, string> = {
  title: "タイトル",
  description: "説明",
  dueDate: "締切",
  scheduledDate: "予定",
  timeBlockStart: "時間枠",
  timeBlockEnd: "時間枠",
  estimateMin: "見積",
  actualMin: "実績",
  project: "プロジェクト",
  tags: "タグ",
  priority: "優先度",
  parentId: "親タスク",
  acceptance: "受け入れ条件",
  links: "リンク",
  steps: "手順",
  assigneeType: "担当",
  assigneeId: "担当AI",
  waitingFor: "待ち相手",
  sortOrder: "並び順",
  recur: "繰り返し",
};

/** 担当の付け替えを、誰にしたかまで言う。担当の欄が無ければ null */
export function describeAssignee(detail: Record<string, unknown>): string | null {
  if (detail.assigneeType === "human") return "担当を自分に戻した";
  if (detail.assigneeType !== "ai" && !("assigneeId" in detail)) return null;
  const id = typeof detail.assigneeId === "string" ? detail.assigneeId : "";
  if (id) return `担当を${actorInfo(`ai:${id}`).label}にした`;
  return detail.assigneeType === "ai" ? "担当をAI(どれでも)にした" : "担当AIの名指しを外した";
}

/**
 * 「更新」の履歴を「締切・予定」のような日本語の項目名の列にする。
 * 担当は誰にしたかまで出す(「担当・担当AI」だけでは、AIに渡ったことに気づけなかった。#384)
 */
export function describeUpdate(detail: Record<string, unknown>): string {
  const assignee = describeAssignee(detail);
  const names = Object.keys(detail)
    .filter((k) => k !== "reason" && k !== "from" && k !== "sent" && !(assignee && (k === "assigneeType" || k === "assigneeId")))
    .map((k) => FIELD_LABELS[k] ?? k);
  const text = [...new Set(names), ...(assignee ? [assignee] : [])].join("・");
  return detail.reason === "auto_release" ? `${text}(共有プールへ戻した)` : detail.sent ? `${text}(送った文の作業を始めた)` : text;
}

/** 自動の戻し(占有や名指しが24時間止まった)の履歴を、外した物の説明にする */
export function describeRelease(detail: Record<string, unknown>): string {
  const parts: string[] = [];
  if (detail.releasedAssignee) parts.push(`担当AI ${String(detail.releasedAssignee).replace(/^[\w-]+:/, "")} の名指し`);
  if (detail.releasedClaim) parts.push(`${String(detail.releasedClaim).replace(/^ai:[\w-]+:/, "")} の占有`);
  return parts.length ? `${parts.join("と")}を外した(24時間止まったため)` : "24時間止まったため戻した";
}

/** actor文字列("human" / "ai:<id>" / "system")を表示用のバッジ種別とラベルに変換 */
/**
 * 画面で使うAIの呼び名。サーバーから読んだ物を端末に覚え、次に開いた時はすぐ使う
 * (読めるまでは「AI haruki」のようにセッション名で出す)
 */
const ALIAS_KEY = "todo:ai-aliases";
let aliasCache: Record<string, string> | null = null;
/** 画面で覚えているAIの呼び名(セッション名 → 呼び名)。追加欄の `@事業` の読み取りにも使う */
export function clientAliases(): Record<string, string> {
  if (aliasCache) return aliasCache;
  try {
    aliasCache = typeof window === "undefined" ? {} : JSON.parse(localStorage.getItem(ALIAS_KEY) ?? "{}");
  } catch {
    aliasCache = {};
  }
  return aliasCache ?? {};
}
export function rememberAiAliases(aliases: Record<string, string>) {
  aliasCache = aliases;
  try {
    localStorage.setItem(ALIAS_KEY, JSON.stringify(aliases));
  } catch {
    // 覚えられない端末では、開くたびに読み直す
  }
}

/**
 * 書き手の名前。secretary は秘書の呼び名(#1371)。描く時に端末の値を読まないよう、呼ぶ側が渡す
 * (components/secretaryName.ts の useSecretaryName。渡さなければ「秘書」。サーバーの描画と最初の描画をそろえる)
 */
export function actorInfo(actor: string, secretary = "秘書"): {
  kind: "human" | "ai" | "system" | "unknown";
  label: string;
} {
  if (actor === "human") return { kind: "human", label: "自分" };
  if (actor === "system") return { kind: "system", label: "自動" };
  // 秘書(#1371。前のクローンの答え #1261 と、秘書長のつつき・任せた種類の札 #1348)。人間の書き込みと取り違えないように、呼び名を出す
  if (actor === "clone" || actor === "chief") return { kind: "system", label: secretary };
  // actor属性が欠落した書き込みは異常として目立たせる(AI共生の記録が信用できなくなるため)
  if (actor === "ai:unknown") return { kind: "unknown", label: "⚠ ID未設定" };
  // セッション名は「claude-code:」などのクライアント名を外して短く見せる(フル名は title で出す)。
  // 先頭に必ず「AI」を付ける。セッションが人の名前(例: haruki)を名乗ると、人間の投稿と取り違えるため
  if (actor.startsWith("ai:")) {
    // 呼び名(事業AI など)があればそれで出す。セッション名と頼む相手が頭の中で結びつかないため
    return { kind: "ai", label: aiDisplayName(actor.slice(3), clientAliases()) };
  }
  return { kind: "system", label: actor };
}

/** 声の会話で言った物(#1846)と、声の会話の AI が人間の頼みとして書いた物(#1848)に添える印 */
export const VOICE_MARK = "声の会話で";
export const TALK_MARK = "声の頼み";

/**
 * コメントを書いた人の名前。秘書が文を書き、人間が押して足した物(#1838)は、記録の書き手が人間のままなので、印を見て秘書と出す。
 * 人間が声で言い、話し相手の AI が文にした物(#1846)は人間の名前、声の会話の AI が書いた物(#1848)はその AI の名前のまま出す。mark は、名前の横に添える印
 */
export function writerInfo(item: { actor: string; detail?: string | null }, secretary = "秘書"): ReturnType<typeof actorInfo> & { mark: string | null } {
  const pen = penOf(item.detail);
  if (pen === "secretary") return { kind: "system", label: secretary, mark: "あなたが押した" };
  return { ...actorInfo(item.actor, secretary), mark: pen === "voice" ? VOICE_MARK : pen === "talk" ? TALK_MARK : null };
}

/** クリックでの巡回順: なし → P1 → P2 → P3 → P0 → なし */
export function nextPriority(current: number | null): number | null {
  if (current === null) return 1;
  if (current === 1) return 2;
  if (current === 2) return 3;
  if (current === 3) return 0;
  return null;
}

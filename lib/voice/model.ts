/**
 * 聞き取り(#398)の型と決まり。画面からも読むので、データベースに触らない
 */

/** これ以上の間、新しい文が来なければ、会話を区切る(秒) */
export const GAP_SEC = 120;

/**
 * Omi の会話が届かない下書きを、聞き取りAIに回すまでの秒(#1131)。
 * Omi は会話が終わると数分で会話の丸ごとを送る。届けば下書きを取り込むので、その間は待つ
 */
export const DRAFT_WAIT_SEC = 15 * 60;

/**
 * open: 話している途中 / closed: 区切れて処理待ち / processed: 聞き取りAIが要約した /
 * merged: Omi の会話に取り込んだ下書き(#1131。画面に出さない)
 */
export type VoiceState = "open" | "closed" | "processed" | "merged";

export const STATE_LABELS: Record<VoiceState, string> = {
  open: "話している途中",
  closed: "処理待ち",
  processed: "要約済み",
  merged: "Omi の会話に取り込み済み",
};

/**
 * 画面と聞き取りAIに見せる段階(#1131)。state より細かい
 * - live: 話している途中(下書き)
 * - waitingOmi: 区切れた下書きで、Omi の会話を待っている
 * - pending: 聞き取りAIの要約を待っている
 * - noText: 全文がまだ無い(Omi の要約だけ。開発者API で全文を取りに行く)
 * - processed: 要約済み(聞き取りAIか、前の作りで回さないと決めた会話)
 * - merged: Omi の会話に取り込んだ下書き
 */
export type VoiceStage = "live" | "waitingOmi" | "pending" | "noText" | "processed" | "merged";

export const STAGE_LABELS: Record<VoiceStage, string> = {
  live: "話している途中",
  waitingOmi: "Omi の会話を待っています",
  pending: "要約待ち",
  noText: "全文なし",
  processed: "要約済み",
  merged: "取り込み済み",
};

/** 要約・まとめの長さの上限。share(記録庫に渡す週の要点)は3〜6行なので短くする(#1203) */
export const MAX_LEN = { title: 80, summary: 2000, digest: 4000, share: 1000 } as const;

/**
 * まとめの種類。day: 1日のまとめ / week: 1週の振り返り(月曜〜日曜) /
 * share: 記録庫に渡す週の要点(#1203。月曜〜日曜)。週の集計に載り、どの AI も読む。
 * 人の名前・取引先の名前・金額・番号・家族の言葉を書かない(人間が案 C を選んだ)
 */
export type DigestKind = "day" | "week" | "share";

export const DIGEST_LABELS: Record<DigestKind, string> = { day: "1日のまとめ", week: "1週の振り返り", share: "記録庫に渡す週の要点" };

/**
 * 持ち場ごとの短い引き継ぎ(#1202 の「その2」)。聞き取りAIが毎朝、1日のまとめと一緒に書く。
 * business は事業AI、dev は開発AI(と、それぞれの作業用の子)だけが、自分宛ての分を読める
 */
export type HandoffArea = "business" | "dev";

export const HANDOFF_LABELS: Record<HandoffArea, string> = { business: "事業AIへ", dev: "開発AIへ" };

/** 1日・1つの持ち場あたり。0〜3行(書く事が無い日は書かない) */
export const HANDOFF_MAX = { lines: 3, chars: 400 } as const;

export interface VoiceHandoff {
  /** 会話の日(日本時間の YYYY-MM-DD) */
  day: string;
  area: HandoffArea;
  text: string;
  createdAt: string;
  /** 宛先の AI が読んだ時刻。書き直すと消える */
  readAt: string | null;
}

/** 日ごと・週の合計の、聞き取りの数(#1203) */
export interface VoiceWeekCounts {
  conversations: number;
  /** 録った時間(分) */
  minutes: number;
  /** 聞き取りAIが会話から作ったタスク(番号の順)。消したタスクは入れない */
  tasks: { id: string; seq: number }[];
  /** Omi の分類(日本語の名前)ごとの会話の数。多い順 */
  kinds: Record<string, number>;
}

/** 記録庫の週の集計に添える、聞き取りの数と要点(#1203)。全文・題名・要約・話し手は入れない */
export interface VoiceWeek {
  days: (VoiceWeekCounts & { day: string })[];
  total: VoiceWeekCounts;
  /** 聞き取りAIが書いた「記録庫に渡す週の要点」。まだ無ければ null */
  points: { text: string; createdAt: string } | null;
  method: string;
}

export interface VoiceDigest {
  id: number;
  kind: DigestKind;
  /** 期間の最初の日と最後の日(日本時間の YYYY-MM-DD) */
  periodStart: string;
  periodEnd: string;
  text: string;
  createdBy: string;
  createdAt: string;
}

/** 言葉で探した時に、当たった所の前後 */
export interface VoiceHit {
  /** title / summary / segment */
  field: "title" | "summary" | "segment";
  segmentId?: number;
  snippet: string;
}

export interface VoiceSegment {
  id: number;
  text: string;
  speaker: string | null;
  isUser: boolean;
  startSec: number | null;
  endSec: number | null;
  receivedAt: string;
}

/** Omi が作った要約の上限(#813)。Omi の文は切って残す(断ると、要約ごと失う) */
export const OMI_LIMITS = { title: 200, overview: 8000, emoji: 16, category: 60, items: 30, item: 500, events: 20, apps: 5, app: 8000 } as const;

/** Omi が会話の終わりに送る要約(#813。Memory Creation Webhook の structured)。#1131 から、Omi の会話1件に1つ(omiId で結ぶ) */
export interface OmiSummary {
  id: number;
  /** Omi の会話の id。同じ会話が送り直されたら書き直す */
  omiId: string;
  /** Omi が区切った会話の始まりと終わり */
  startedAt: string;
  finishedAt: string;
  title: string | null;
  overview: string | null;
  emoji: string | null;
  category: string | null;
  actionItems: { description: string; completed: boolean }[];
  /** 会話に出た予定。start は Omi が書いた時刻(ISO)、duration は分 */
  events: { title: string; start: string | null; duration: number | null; description: string | null }[];
  /** Omi のアプリ(要約の追加の型など)が書いた結果 */
  apps: { app: string | null; content: string }[];
  receivedAt: string;
}

export interface VoiceConversation {
  id: number;
  state: VoiceState;
  startedAt: string;
  lastAt: string;
  chars: number;
  title: string | null;
  summary: string | null;
  taskIds: string[];
  /** 聞き取りAIが付けた日付の注記(#398 の A) */
  noteIds: number[];
  /** 人間が「残す」にした会話。バックアップに入る(#398 の F) */
  keep: boolean;
  processedBy: string | null;
  processedAt: string | null;
  /** 一覧で見せる書き出し */
  preview: string;
  /** live: 話すそばの文字起こしで作った下書き / omi: Omi の会話(#1131) */
  source: "live" | "omi";
  /** Omi の会話の id(下書きは null) */
  omiId: string | null;
  /** 全文が Omi の物か(false は、まだ無いか、下書きから移した文) */
  omiText: boolean;
  stage: VoiceStage;
  /** 取り込んだ先の Omi の会話(取り込んだ下書きだけ) */
  mergedInto: number | null;
  /** この会話の Omi の要約(#813)。#1131 から0件か1件(Omi の会話の id で結ぶ。要約が後回しの時は0件) */
  omi: OmiSummary[];
  segments?: VoiceSegment[];
  /** 言葉で探した時だけ付く */
  hits?: VoiceHit[];
}

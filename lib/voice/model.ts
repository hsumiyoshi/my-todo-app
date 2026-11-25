/**
 * 聞き取り(#398)の型と決まり。画面からも読むので、データベースに触らない
 */

/** これ以上の間、新しい文が来なければ、会話を区切る(秒) */
export const GAP_SEC = 120;

/** open: 話している途中 / closed: 区切れて処理待ち / processed: 聞き取りAIが要約した */
export type VoiceState = "open" | "closed" | "processed";

export const STATE_LABELS: Record<VoiceState, string> = {
  open: "話している途中",
  closed: "処理待ち",
  processed: "要約済み",
};

/** 要約・まとめの長さの上限 */
export const MAX_LEN = { title: 80, summary: 2000, digest: 4000 } as const;

/** まとめの種類。day: 1日のまとめ / week: 1週の振り返り(月曜〜日曜) */
export type DigestKind = "day" | "week";

export const DIGEST_LABELS: Record<DigestKind, string> = { day: "1日のまとめ", week: "1週の振り返り" };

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

/** Omi が会話の終わりに送る要約(#813。Memory Creation Webhook の structured)。全文は持たない(即時送信の全文がある) */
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
  /** 時刻が重なる、Omi が作った要約(#813)。Omi は自分の決まりで区切るので、1つの要約が前後の会話にまたがる事もある */
  omi: OmiSummary[];
  segments?: VoiceSegment[];
  /** 言葉で探した時だけ付く */
  hits?: VoiceHit[];
}

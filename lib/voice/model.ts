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
  segments?: VoiceSegment[];
  /** 言葉で探した時だけ付く */
  hits?: VoiceHit[];
}

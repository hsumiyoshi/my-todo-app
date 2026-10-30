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

/** 要約の長さの上限 */
export const MAX_LEN = { title: 80, summary: 2000 } as const;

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
  processedBy: string | null;
  processedAt: string | null;
  /** 一覧で見せる書き出し */
  preview: string;
  segments?: VoiceSegment[];
}

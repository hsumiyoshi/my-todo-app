/**
 * 文の中のタスクの番号に添える、短い状態(#1753)。番号を開かなくても、済んだ話か、誰の番かが分かるようにする。
 * 画面とテストからも読むので、データベースに触れない
 */
export type RefTone = "you" | "ai" | "done" | "rest";

export interface RefState {
  label: string;
  tone: RefTone;
}

interface Row {
  status: string;
  assigneeType: string;
  reportedAt?: string | null;
  waitingFor?: string | null;
  scheduledDate?: string | null;
  talk?: unknown;
}

/** today は YYYY-MM-DD(サーバーの日付)。blocked は、済んでいない前提がある印 */
export function refState(t: Row, today: string, blocked = false): RefState {
  if (t.status === "done") return { label: "済み", tone: "done" };
  if (t.status === "archived") return { label: "片付けた", tone: "done" };
  if (t.status === "waiting" || (t.status === "doing" && t.reportedAt)) return { label: "あなたの番", tone: "you" };
  // 完了した後のやり取り(#1816)で、AI の答えを待っている
  if (t.talk) return { label: "AIの番", tone: "ai" };
  if (t.waitingFor) return { label: "返事待ち", tone: "rest" };
  if (t.status === "doing") return t.assigneeType === "ai" ? { label: "AIが作業中", tone: "ai" } : { label: "あなたが作業中", tone: "you" };
  if (t.scheduledDate && t.scheduledDate > today) return { label: `${Number(t.scheduledDate.slice(5, 7))}/${Number(t.scheduledDate.slice(8, 10))}から`, tone: "rest" };
  if (t.status === "backlog") return { label: "いつか", tone: "rest" };
  if (t.status === "inbox") return { label: "未整理", tone: "rest" };
  // 前提が済むまで動けない物を「AIの番」と出すと、待てば進むように見える(36回目のレビュー)
  if (blocked) return { label: "前提待ち", tone: "rest" };
  return t.assigneeType === "ai" ? { label: "AIの番", tone: "ai" } : { label: "あなたがやる", tone: "you" };
}

/** 夜に預かっている物(#1748)に出す状態。誰の番かも、中身も、朝まで出さない */
export const HELD_STATE: RefState = { label: "朝に届く", tone: "rest" };

/** 番号に添えて、画面へ返す物 */
export interface RefInfo extends RefState {
  id: string;
  title: string;
}

/** 番号を押した時の小さな窓の中身。3行(purpose・decided・next)は、頭の地図(#1744)の枝と同じ */
export interface RefPeek extends RefInfo {
  seq: number;
  purpose: string | null;
  /** old は、人間の最後の言葉の方が新しい印(頭の地図と同じ) */
  decided: { text: string; at: string; old: boolean } | null;
  next: string | null;
}

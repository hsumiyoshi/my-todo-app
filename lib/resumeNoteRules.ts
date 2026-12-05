/**
 * タスクのしおり(#1122 の B)の、画面でも使う決まり。データベースを読まない(画面から読み込むため)。
 * 人間は「やってる最中は頭の中にあるからいいけど、間が開くと状況忘れちゃう」と書いた。
 * 作業中のタスクを閉じる時に「次にやる事」を1行だけ残せるようにし、次に開くと窓の一番上に出す
 */

/** しおりの長さ(字) */
export const RESUME_NOTE_MAX = 80;
/** これだけ開いていたら、閉じる時に聞く(ちらっと見ただけの時は聞かない) */
export const PROMPT_AFTER_MS = 20_000;

/** しおりの文を整える。空なら null(消す)。長すぎる・2行以上は、理由を返す */
export function cleanResumeNote(text: unknown): { note: string | null } | { error: string } {
  if (typeof text !== "string") return { error: "しおりは文字で書いてください" };
  const t = text.trim();
  if (!t) return { note: null };
  if (/[\r\n]/.test(t)) return { error: "しおりは1行で書いてください" };
  if (t.length > RESUME_NOTE_MAX) return { error: `しおりは${RESUME_NOTE_MAX}字までです(今は${t.length}字)` };
  return { note: t };
}

/**
 * 閉じる時に「次にやる事」を聞くか。
 * - 人間の担当で、作業中のタスクだけ(済んだ・寝かせた物は聞かない)
 * - 20秒以上開いていた時だけ
 * - 開いている間に、しおりを書いていない時だけ
 * - 今日このタスクで「飛ばす」を押していない時だけ(何度も聞かない)
 */
export function shouldPromptNote(o: {
  status: string | null | undefined;
  assigneeType: string | null | undefined;
  openedAtMs: number;
  nowMs: number;
  noteAt: string | null | undefined;
  skippedToday: boolean;
}): boolean {
  if (o.status !== "doing" || o.assigneeType !== "human") return false;
  if (o.nowMs - o.openedAtMs < PROMPT_AFTER_MS) return false;
  if (o.noteAt && Date.parse(o.noteAt) >= o.openedAtMs) return false;
  return !o.skippedToday;
}

/** 誰が書いたか(画面に出す)。人間は「あなた」、AI は「AI」 */
export function noteAuthor(by: string | null | undefined): string {
  return by === "human" ? "あなた" : "AI";
}

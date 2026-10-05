/**
 * 回答の言葉の判定(画面と台帳で共有する。DB に触れない)。
 * 画面が別の正規表現で回答先を予告し、台帳の判定と食い違っていた(21回目)
 */

/** 「不要なので片付けてよいか」の質問で、人間が選ぶと台帳が Archive する選択肢 */
export const ARCHIVE_OPTION = "Archive する";

export const normalizeAnswer = (s: string) =>
  s
    // 全角の英数字(「Ａｒｃｈｉｖｅ」)も同じに扱う
    .normalize("NFKC")
    .replace(/\s+/g, "")
    .toLowerCase()
    // 末尾の句読点(iPhone の自動句読点など)は落とす
    .replace(/[。.!！]+$/u, "")
    .replace(/^アーカイブ/u, "archive");

/**
 * 人間の回答が「Archive する」か。空白・大文字小文字・末尾の句読点・「アーカイブする」は同じに扱う。
 * 先頭の行で決める(コメント欄で「Archive する」の後に理由を添えると片付かなかった)
 */
export function isArchiveAnswer(answer: string): boolean {
  const head = normalizeAnswer(answer.trim().split("\n")[0] ?? "");
  return head === normalizeAnswer(ARCHIVE_OPTION) || head === "archive";
}

/** 選択肢の一覧に対して、その回答で片付けるか(選択肢のある質問は「Archive する」を出した時だけ) */
export function archivesWithOptions(options: string[], answer: string): boolean {
  if (!isArchiveAnswer(answer)) return false;
  return options.length === 0 || options.some((o) => o.trim() === ARCHIVE_OPTION);
}

/**
 * コメント欄の文を、未回答の質問のどれへの回答にするか(古い順の一覧を渡す)。
 * 片付けの回答 → 片付けを聞いた質問。選択肢が1つの質問とだけ一致 → その質問。それ以外 → 最も古い質問
 */
export function pickAnswerTarget<Q extends { options: string[] }>(open: Q[], text: string): Q | undefined {
  if (open.length === 0) return undefined;
  const head = text.trim().split("\n")[0]?.trim() ?? "";
  const archive = open.find((q) => q.options.length > 0 && archivesWithOptions(q.options, text));
  const byOption = open.filter((q) => q.options.some((o) => o.trim() === head));
  return archive ?? (byOption.length === 1 ? byOption[0] : open[0]);
}

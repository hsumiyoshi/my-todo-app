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
 * 「担当を人間に戻すか」の質問で、人間が選ぶと台帳が担当を人間に戻す選択肢(#364)。
 * AIは人間が決めた担当を変えられないため、答えても誰も戻さず、AIの一覧に残り続けた
 */
export const TAKE_BACK_OPTION = "自分でやる";

/**
 * 人間の回答(または選択肢)が「自分でやる」か。空白・末尾の句読点は無視し、括弧の補足(「自分でやる(担当を戻す)」)も同じに扱う。
 * 「自分でやる部分を分ける」のように作業の語が続く物は含めない
 */
export function isTakeBackAnswer(answer: string): boolean {
  const head = normalizeAnswer(answer.trim().split("\n")[0] ?? "");
  return /^自分でやる(\(.*\))?$/u.test(head);
}

/** 選択肢の一覧に対して、その回答で担当を人間に戻すか(選択肢のある質問は「自分でやる」を出した時だけ) */
export function takesBackWithOptions(options: string[], answer: string): boolean {
  if (!isTakeBackAnswer(answer)) return false;
  return options.length === 0 || options.some((o) => isTakeBackAnswer(o));
}

/**
 * コメント欄の文を、未回答の質問のどれへの回答にするか(古い順の一覧を渡す)。
 * 片付けの回答 → 片付けを聞いた質問。「自分でやる」→ 担当を戻すか聞いた質問。
 * 選択肢が1つの質問とだけ一致 → その質問。それ以外 → 最も古い質問
 */
export function pickAnswerTarget<Q extends { options: string[] }>(open: Q[], text: string): Q | undefined {
  if (open.length === 0) return undefined;
  const head = text.trim().split("\n")[0]?.trim() ?? "";
  const archive = open.find((q) => q.options.length > 0 && archivesWithOptions(q.options, text));
  const takeBack = open.find((q) => q.options.length > 0 && takesBackWithOptions(q.options, text));
  const byOption = open.filter((q) => q.options.some((o) => o.trim() === head));
  return archive ?? takeBack ?? (byOption.length === 1 ? byOption[0] : open[0]);
}

/**
 * 書いて答える選択肢(#707)。「〜を書いて答える」のような選択肢は、押しても書く欄が無く、
 * 人間は毎回「ほかの答えを書く」を使っていた。画面はこの選択肢を押すと、書く欄を開く。
 * 書かずに送ることもできる(見分けを外した時でも、ふつうの選択肢と同じに答えられるように)
 */
// 「〜を書く」だけでは決めない。「報告にも金額を書く」のように、AIに書かせる選択肢がある(プライベートAIの #693 の質問)
const WRITE_IN = /書いて(答|回答|伝|送|教|返)|(自分|コメント|ここ|欄)で書|入力|記入|を教え|教えます|自由に|^(その他|ほか|他)(\(|$)/u;
/** 書く語を含んでも、人間が書くのではない物(AIに書かせる・書いてある物を選ぶ) */
const NOT_WRITE_IN = /書き直|書き換|書いてあ|書いた|AIが|AIに/u;

export function isWriteInOption(option: string): boolean {
  const o = option.normalize("NFKC").trim();
  if (o === ARCHIVE_OPTION || isTakeBackAnswer(o)) return false;
  return WRITE_IN.test(o) && !NOT_WRITE_IN.test(o);
}

/**
 * 書いて答える選択肢の答え。1行目に選んだ選択肢、2行目から書いた文を置く
 * (「Archive する」「自分でやる」と同じく、先頭の行が選んだ物。AIは1行目でどの選択肢かが分かる)。
 * 書かなかった時は、選択肢だけを返す
 */
export function withWrittenText(option: string, text: string): string {
  const t = text.trim();
  return t ? `${option}\n${t}` : option;
}

/**
 * 「送る」で送る答え(#1811)。選択肢を選んだだけで、文が空なら、その選択肢を送る。
 * 添えた物があると、文が空でも送れる。文だけを送ると、選んだ選択肢が落ちて、ファイルだけが答えとして届いた(答えは取り消せない)
 */
export function answerToSend(option: string | null, text: string): { answer: string; byOption: boolean } {
  if (option === null) return { answer: text, byOption: false };
  if (isWriteInOption(option)) return { answer: withWrittenText(option, text), byOption: true };
  return text.trim() ? { answer: text, byOption: false } : { answer: option, byOption: true };
}

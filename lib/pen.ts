/**
 * コメントの文を、だれが書いたか(#1838)。画面と AI の読む文の両方が使う。データベースには触れない。
 *
 * 秘書が窓の札で書き、人間が押して足したコメントは、記録の書き手(actor)を「人間」のままにし、文を書いた印(pen)を付ける。
 * 書き手を変えると、AI の返信待ち・見張り・読まずに書くのを断る守りが、どれも「人間の発言」として数えなくなるため
 */
export const SECRETARY_PEN = "secretary";

/** AI の読む文に出す、書いた人 */
export const PEN_FOR_AI = "秘書(人間が押して送った。人間の頼みとして受け取る)";
/** 秘書が自分で読む文に出す、書いた人 */
export const PEN_FOR_SELF = "あなた(人間が札を押した)";

type Detail = { pen?: unknown; text?: unknown } | null;
const parse = (detail: unknown): Detail => {
  if (typeof detail !== "string") return (detail as Detail) ?? null;
  try {
    return JSON.parse(detail) as Detail;
  } catch {
    return null;
  }
};

/** 秘書が文を書き、人間が押して足したコメントか。detail は記録の JSON の文字列か、読んだ後の物 */
export const isPenned = (detail: unknown): boolean => parse(detail)?.pen === SECRETARY_PEN;

/** AI に渡すコメントの文。書いた人の欄が無い所(返信待ちの文など)では、頭に印を付ける */
export function textForAi(detail: unknown): string {
  const text = String(parse(detail)?.text ?? "");
  return isPenned(detail) ? `【秘書が書き、人間が押して送った】${text}` : text;
}

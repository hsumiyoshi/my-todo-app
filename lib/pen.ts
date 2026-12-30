/**
 * コメントの文を、だれが書いたか(#1838・#1846・#1848)。画面と AI の読む文の両方が使う。データベースには触れない。
 *
 * - secretary: 秘書が窓の札で書き、人間が押して足した(#1838)
 * - voice: 人間が声で言い、話し相手の AI が文にした(#1846。lib/live)
 * - talk: 声の会話の間に、話し相手の AI が、ほかの AI のタスクへ自分の名前で書いた(#1848)。人間の頼みとして届ける
 *
 * 前の2つは、記録の書き手(actor)を「人間」のままにし、文を書いた印(pen)を付ける。
 * 書き手を変えると、AI の返信待ち・見張り・読まずに書くのを断る守りが、どれも「人間の発言」として数えなくなるため。
 * talk は、人間がはっきり頼んだ言葉とは限らないので、書き手を AI のままにする。届ける所だけ、人間の発言と同じに数える(fromHuman)
 */
export const SECRETARY_PEN = "secretary";
export const VOICE_PEN = "voice";
export const TALK_PEN = "talk";
export type Pen = typeof SECRETARY_PEN | typeof VOICE_PEN | typeof TALK_PEN;

/** forAi は AI の読む記録に出す、書いた人。forSelf は秘書が自分で読む文に出す物。head は、書いた人の欄が無い所で、文の頭に付ける印 */
const PENS: Record<Pen, { forAi: string; forSelf: string; head: string }> = {
  secretary: { forAi: "秘書(人間が押して送った。人間の頼みとして受け取る)", forSelf: "あなた(人間が札を押した)", head: "【秘書が書き、人間が押して送った】" },
  voice: { forAi: "人間が声で言い、話し相手の AI が文にした(人間の言葉として受け取る)", forSelf: "人間(声の会話で)", head: "【人間が声で言い、話し相手の AI が文にした】" },
  talk: { forAi: "声の会話の AI(人間の頼みとして届いた。人間の答えや、本番に出す許可には数えない)", forSelf: "声の会話の AI(人間の頼みとして)", head: "【声の会話の AI が、人間の頼みとして書いた】" },
};

type Detail = { pen?: unknown; text?: unknown } | null;
const parse = (detail: unknown): Detail => {
  if (typeof detail !== "string") return (detail as Detail) ?? null;
  try {
    return JSON.parse(detail) as Detail;
  } catch {
    return null;
  }
};

/** 文を書いた印。人間が自分で書いた物と、AI の物は null。detail は記録の JSON の文字列か、読んだ後の物 */
export function penOf(detail: unknown): Pen | null {
  const pen = parse(detail)?.pen;
  return typeof pen === "string" && Object.hasOwn(PENS, pen) ? (pen as Pen) : null;
}

/** AI が返すべき、人間の側の発言か。人間の名前の物と、声の会話の AI が人間の頼みとして書いた物(#1848) */
export const fromHuman = (actor: string, detail: unknown): boolean => actor === "human" || (actor.startsWith("ai:") && penOf(detail) === TALK_PEN);

/** 声の会話で頼まれた物か(人間が声で言った物・声の会話の AI が人間の頼みとして書いた物) */
export const voiced = (detail: unknown): boolean => [VOICE_PEN, TALK_PEN].includes(penOf(detail) ?? "");

/** AI の読む記録に出す、書いた人。印が無ければ null */
export const penForAi = (detail: unknown): string | null => {
  const pen = penOf(detail);
  return pen && PENS[pen].forAi;
};
/** 秘書が自分で読む文に出す、書いた人。印が無ければ null */
export const penForSelf = (detail: unknown): string | null => {
  const pen = penOf(detail);
  return pen && PENS[pen].forSelf;
};

/** AI に渡すコメントの文。書いた人の欄が無い所(返信待ちの文など)では、頭に印を付ける */
export function textForAi(detail: unknown): string {
  const text = String(parse(detail)?.text ?? "");
  const pen = penOf(detail);
  return pen ? `${PENS[pen].head}${text}` : text;
}

import type { Book } from "./store";

/**
 * お返し帳(#382)を読み書きできるAIと、その冊。私用はプライベートAI、事業は事業AIだけ。
 * 名前に結び付けた鍵(#329。「守り」の画面で人間が発行する)の時だけ認める。
 * 全員で使う鍵(API_TOKEN)は X-Actor-Id で名乗りを変えられるので、どの冊も読めない
 */
export const AI_BOOKS: Readonly<Record<string, Book>> = {
  "ai:claude-code:private": "private",
  "ai:claude-code:haruki": "business",
};

export const NO_ACCESS =
  "お返し帳は、プライベートAI(私用)と事業AI(事業)に結び付けた鍵でだけ使えます。鍵は人間が「守り」の画面で発行します";

/** このAIが読み書きできる冊。読めなければ null */
export function bookForAi(actor: string, boundAi: boolean): Book | null {
  if (!boundAi) return null;
  return AI_BOOKS[actor] ?? null;
}

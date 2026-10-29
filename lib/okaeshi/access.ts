import type { Book } from "./store";

/**
 * お返し帳(#382)を読み書きできるAIと、その冊。私用はプライベートAI、事業は事業AIだけ。
 * 名乗り(X-Actor-Id。名前に結び付けた鍵ならその名前)で決める。
 * 全員で使う鍵でも使える。人間が「専用の鍵は要らない」と決めた(名乗りを変えれば別の冊が読めることは受け入れた)
 */
export const AI_BOOKS: Readonly<Record<string, Book>> = {
  "ai:claude-code:private": "private",
  "ai:claude-code:haruki": "business",
};

export const NO_ACCESS = "お返し帳は、プライベートAI(私用)と事業AI(事業)だけが使えます";

/** このAIが読み書きできる冊。読めなければ null */
export function bookForAi(actor: string): Book | null {
  return AI_BOOKS[actor] ?? null;
}

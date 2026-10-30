/**
 * 書き出した1行に似た、登録済みのタスクを探す(今日の始めの「仕分ける」#390)。
 * 同じ事を二重に起票しないための手がかりで、決めるのは人間。DB は読まない(端末でも使うため)
 */

/** 比べる前に、全角・半角と大文字・小文字をそろえ、空白・記号・タグ(#名前)を外す */
export function normalize(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/#\S+/gu, "")
    .replace(/[\s\p{P}\p{S}]/gu, "");
}

function bigrams(s: string): string[] {
  if (s.length < 2) return s ? [s] : [];
  return Array.from({ length: s.length - 1 }, (_, i) => s.slice(i, i + 2));
}

/**
 * 題名の近さ(0〜1)。2文字ずつの組の重なり(Dice 係数)で測る。
 * 3文字以上の片方を、もう片方が丸ごと含む時は 0.9 以上にする(「確定申告」と「確定申告の書類を探す」)
 */
export function titleSimilarity(a: string, b: string): number {
  const x = normalize(a);
  const y = normalize(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const bx = bigrams(x);
  const rest = bigrams(y);
  let common = 0;
  for (const g of bx) {
    const i = rest.indexOf(g);
    if (i >= 0) {
      common++;
      rest.splice(i, 1);
    }
  }
  const dice = (2 * common) / (bx.length + bigrams(y).length);
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length >= 3 && long.includes(short) ? Math.max(dice, 0.9) : dice;
}

/** 似ているとみなす近さの下限 */
export const SIMILAR_MIN = 0.4;

/** 書き出した1行に似たタスクを、近い順に limit 件まで */
export function similarTasks<T extends { title: string }>(line: string, tasks: T[], limit = 3): T[] {
  return tasks
    .map((t) => ({ t, score: titleSimilarity(line, t.title) }))
    .filter((x) => x.score >= SIMILAR_MIN)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.t);
}

/**
 * 登録済みを、題名の一部で探す(仕分けながら、同じ事が無いかを人間が自分で探す。#390)。
 * そろえた後の題名が、そろえた後の言葉を含む物を limit 件まで。言葉が空なら何も返さない
 */
export function searchTasks<T extends { title: string }>(query: string, tasks: T[], limit = 20): T[] {
  const q = normalize(query);
  if (!q) return [];
  return tasks.filter((t) => normalize(t.title).includes(q)).slice(0, limit);
}

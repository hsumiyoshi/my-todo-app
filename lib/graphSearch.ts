/**
 * 依存図の画面でタスクを探す(#637)。図はカードを場所で見せるので、題名や番号からは探せなかった。
 * 全角と半角・大文字と小文字の違いを無視し、空白で区切った語をすべて含む物を当たりとする。
 * 画面(components/)とテストの両方から使うので、ほかの物に頼らない
 */

const norm = (s: string) => s.normalize("NFKC").toLowerCase();

/** 探す語。空白(全角も)で区切る。空なら [] */
export function searchTokens(query: string): string[] {
  return norm(query).split(/\s+/).filter(Boolean);
}

/** text が、語をすべて含むか。語が無ければ当たりにしない(絞っていない時に、全部を当たりにしない) */
export function matchesTokens(text: string, tokens: string[]): boolean {
  if (tokens.length === 0) return false;
  const hay = norm(text);
  return tokens.every((t) => hay.includes(t));
}

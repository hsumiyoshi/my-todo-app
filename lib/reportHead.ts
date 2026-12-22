/**
 * 報告の頭だけを出す時の切り方(#1639)。前は400字ちょうどで切り、表の途中で切れて記号のまま出ていた。
 * 行の終わりで切り、表と囲み(```)の途中・見出しの直後では切らない
 */

/** 頭に出す長さの目安 */
export const REPORT_HEAD = 400;
/** 残りがこれより短ければ、切らずに全部出す(押しても数行しか増えない) */
export const REPORT_REST_MIN = 200;

const isTable = (line: string | undefined) => line !== undefined && /^\s*\|.*\|\s*$/.test(line);
const isHeading = (line: string) => /^\s{0,3}#{1,6}\s/.test(line);

/** 頭に出す文。切らない時は、渡した文をそのまま返す */
export function reportHead(text: string, max = REPORT_HEAD): string {
  if (text.length < max + REPORT_REST_MIN) return text;
  const lines = text.split("\n");
  let fence = false;
  let at = 0;
  // 目安までの一番後ろの切れ目と、目安の後の最初の切れ目
  let before = 0;
  let after = 0;
  for (let i = 0; i < lines.length && !after; i++) {
    const line = lines[i];
    at += line.length + 1;
    if (/^\s*```/.test(line)) fence = !fence;
    if (fence || !line.trim() || isHeading(line) || (isTable(line) && isTable(lines[i + 1]))) continue;
    if (at <= max) before = at;
    else after = at;
  }
  // 目安の手前の切れ目が頭に寄りすぎる時(長い表の前など)は、切れ目の後ろまで出す
  const cut = before >= max / 2 ? before : after;
  if (!cut || text.length - cut < REPORT_REST_MIN) return text;
  return text.slice(0, cut).trimEnd();
}

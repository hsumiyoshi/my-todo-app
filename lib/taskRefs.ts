/**
 * 文の中のタスクの番号(#633)。AIの説明・コメント・質問は「タスク#616 → #617」のように番号で他のタスクを指す。
 * 番号は文字のままで、指されたタスクを開くには、一覧で番号を探すしかなかった。
 * 番号を見つけて、押せば開けるリンクにする
 */

/** 番号の形。5桁まで(6桁は色の指定 #123456 と見分けられない)。後ろに英数字が続く物は番号と見ない */
const REF_RE = /#(\d{1,5})(?![\w])/g;

/** 直前がこの文字なら番号と見ない(「##」・URL や色の続き・「&#123;」) */
const NOT_BEFORE = /[\w#&/]/;
/** 直前がこの語なら番号と見ない(GitHub の PR の番号。タスクの番号と重なる) */
const PR_BEFORE = /(?:PR|pr|Pr|pull request|pull\/|プルリク|プルリクエスト)\s*$/;

export type RefPart = { seq: null; text: string } | { seq: number; text: string };

/** 番号の横に出す題名の長さ(字)。長い題名は切って「…」を付ける(#1429) */
export const REF_TITLE_SHOW = 20;

/** 番号の横に出す、短い題名 */
export function shortRefTitle(title: string, max = REF_TITLE_SHOW): string {
  const t = title.replace(/\s+/g, " ").trim();
  const chars = Array.from(t);
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : t;
}

/**
 * 番号のすぐ後ろ(か、すぐ前)に、もう題名が書いてあるか(#1429)。
 * 「#952「チャットが繋がらない」」「「チャットが繋がらない」(#952)」の形は、題名を重ねて出さない
 */
export function titleWrittenNear(before: string, after: string): boolean {
  return /^\s*[「『]/.test(after) || /[」』]\s*[(（]?\s*$/.test(before);
}

/** index の位置の「#数字」が、タスクの番号か */
export function isTaskRefAt(text: string, index: number): boolean {
  const before = index > 0 ? text[index - 1] : "";
  if (before && NOT_BEFORE.test(before)) return false;
  return !PR_BEFORE.test(text.slice(Math.max(0, index - 16), index));
}

/** 文を、タスクの番号の所(seq あり)と、それ以外(seq が null)に分ける。つなぐと元の文に戻る */
export function splitTaskRefs(text: string): RefPart[] {
  const parts: RefPart[] = [];
  let last = 0;
  REF_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = REF_RE.exec(text)) !== null) {
    if (!isTaskRefAt(text, m.index)) continue;
    if (m.index > last) parts.push({ seq: null, text: text.slice(last, m.index) });
    parts.push({ seq: Number(m[1]), text: m[0] });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ seq: null, text: text.slice(last) });
  return parts;
}

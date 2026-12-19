/**
 * 頼みのボタン(#1547)。押すと、書く欄の頭に頼みの名前を入れて止まる(すぐには送らない)。
 * 人間が「いつも欄に入れる」を選んだ(質問679)。前は名前だけをすぐ送り、
 * 「モンテのコメント」のように中身を貼って使う頼みが、中身の無い発言になっていた。
 *
 * - 欄が空なら「名前」と改行を入れる。続けて中身を貼る・書く
 * - 欄に書きかけがあれば、その前に「名前」と改行を足す(先に貼ってから押しても、1回の発言になる)
 * - 欄が既にその名前で始まっていれば、そのまま
 * - 欄が別の頼みの名前だけなら、押した方の名前に入れ替える(押し間違いを直せる)
 *
 * 受付は、発言の頭の名前で頼みを呼んだと見る(lib/chat/skills.ts の calledSkill)。名前の後ろは、人間が足した中身として渡る。
 * 画面だけで使う(DB は読まない)
 */

/** 名前の後ろに続いてよい物(空白か句読点)。lib/chat/skills.ts の BOUNDARY と同じ */
const BOUNDARY = /^[\s\p{P}]/u;

/** text が name で始まり、名前の後ろが空か、空白・句読点で区切れているか */
export function startsWithSkill(text: string, name: string): boolean {
  if (!name || !text.startsWith(name)) return false;
  const rest = text.slice(name.length);
  return rest === "" || BOUNDARY.test(rest);
}

/** 押した後の、書く欄の文。names は登録した頼みの名前の全部 */
export function textWithSkill(text: string, name: string, names: string[] = []): string {
  const body = text.replace(/^\s+/, "");
  if (startsWithSkill(body, name)) return text;
  const only = body.trim();
  if (only && names.some((n) => n !== name && n === only)) return `${name}\n`;
  return body ? `${name}\n${body}` : `${name}\n`;
}

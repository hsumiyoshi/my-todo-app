/**
 * 「| 」の表の列幅を、中身から決める(#1741)。
 * 日本語は1文字ごとに折り返せるので、ブラウザは、短い列を1文字の幅まで縮めてよいと見る。
 * スマホで「使う候補」が縦に1文字ずつ並び、隣の列には余白が残っていた。列ごとに、縮めてよい下限を付ける。
 * 画面から外して、試験で確かめる
 */

/** この字数(全角)までの列は、折り返さない。「本人確認書類」の6字まで */
export const NOWRAP_EM = 6;
/** 長い文の列の下限(全角の字数)。3列までは、スマホの幅に収まる方を取る */
export const FLOOR_EM = 7;
/** 列が4つ以上の時の、長い文の列の下限の上。どうせ横に送るので、縦に長くならない幅を取る */
export const FLOOR_WIDE_EM = 12;

/** 「| 」の表の行か */
export const isTableLine = (line: string): boolean => /^\s*\|.*\|\s*$/.test(line);

/** 表の1行を、欄に分ける */
export const tableRow = (line: string): string[] =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());

/** 見出しと中身の間の、区切りの行(|---|)か */
export const isRuleRow = (row: string[]): boolean => row.length > 0 && row.every((c) => /^:?-{2,}:?$/.test(c));

/** 文の中の、表の欄の全部(区切りの行と、``` で囲んだ所は除く)。画面に出る文にして返す */
export function tableCells(text: string): string[] {
  return text
    .split("```")
    .filter((_, i) => i % 2 === 0)
    .flatMap((part) => part.split("\n"))
    .filter(isTableLine)
    .map(tableRow)
    .filter((row) => !isRuleRow(row))
    .flat()
    .map((c) => shown(c).trim());
}

/** 列の決まり。nowrap は折り返さない列、floorEm は縮めてよい下限(全角の字数)。どちらも無ければ、決めずに任せる */
export interface MdColumn {
  nowrap: boolean;
  floorEm: number | null;
}

/** 書式の記号を外した、画面に出る文 */
function shown(cell: string): string {
  return cell
    .replace(/!\[([^\]\n]*)\]\([^)\s]+\)/g, (_, name: string) => `🖼 ${name || "画像"}`)
    .replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, "$1")
    .replace(/\*\*|~~|`/g, "");
}

/** 画面に出る幅の見積り(全角を1とする)。半角の英数字は 0.6 に数える */
export function cellEm(cell: string): number {
  let em = 0;
  for (const ch of shown(cell).trim()) {
    const c = ch.codePointAt(0)!;
    if (c === 0x200d || (c >= 0xfe00 && c <= 0xfe0f)) continue; // 絵文字をつなぐ字・見た目を選ぶ字は、幅を持たない
    em += c >= 0x1100 || (c >= 0x2010 && c <= 0x2bff) ? 1 : 0.6;
  }
  return Math.round(em * 10) / 10;
}

/** 表の列ごとの決まり。rows は見出しも含めた全部の行(区切りの行は除く) */
export function mdColumns(rows: string[][]): MdColumn[] {
  const count = Math.max(0, ...rows.map((r) => r.length));
  const needs = Array.from({ length: count }, (_, ci) => Math.max(0, ...rows.map((r) => cellEm(r[ci] ?? ""))));
  return needs.map((need) => {
    if (need <= NOWRAP_EM) return { nowrap: true, floorEm: null };
    if (count <= 3) return { nowrap: false, floorEm: Math.min(need, FLOOR_EM) };
    // 列が多い表は、長い文の列ほど広く取る(18字で7.5・54字以上で12)
    return { nowrap: false, floorEm: Math.round(Math.min(FLOOR_WIDE_EM, NOWRAP_EM + (need - NOWRAP_EM) / 8) * 10) / 10 };
  });
}

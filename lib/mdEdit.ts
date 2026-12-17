/**
 * 書く欄の書式ボタン(#806 の D)。選んだ所に Markdown の記号を付け外しする。
 * スマホでは「**」や「```」を打つのが手間で、書式が使われていなかった。画面から外して、試験で確かめる
 */

export type MdAction = "bold" | "bullet" | "number" | "check" | "quote" | "link" | "code";

export interface MdEdit {
  value: string;
  /** 次に選ぶ所(書いた後に続けて打てるように、カーソルを置く) */
  start: number;
  end: number;
}

/** ボタンの並びと、画面に出す字・読み上げの名前 */
export const MD_BUTTONS: { action: MdAction; label: string; name: string }[] = [
  { action: "bold", label: "B", name: "太字" },
  { action: "bullet", label: "・", name: "箇条書き" },
  { action: "number", label: "1.", name: "番号付き" },
  { action: "check", label: "☐", name: "チェック欄" },
  { action: "quote", label: "❝", name: "引用" },
  { action: "link", label: "🔗", name: "リンク" },
  { action: "code", label: "</>", name: "コード" },
];

/** 行の頭の記号。付け外しと、別の記号への付け替えに使う */
const LINE_MARK: Record<"bullet" | "number" | "check" | "quote", RegExp> = {
  bullet: /^- (?!\[[ xX]\] )/,
  check: /^- \[[ xX]\] /,
  number: /^\d+\. /,
  quote: /^> /,
};
/** 箇条書きの記号(付け替える時に外す物) */
const ANY_LIST = /^(- \[[ xX]\] |- |\* |\d+\. )/;

/** 選んだ所を挟む(太字・インラインコード)。何も選んでいなければ、記号の間にカーソルを置く */
function wrap(value: string, start: number, end: number, mark: string): MdEdit {
  const sel = value.slice(start, end);
  const next = value.slice(0, start) + mark + sel + mark + value.slice(end);
  return { value: next, start: start + mark.length, end: start + mark.length + sel.length };
}

/** 選んだ行(カーソルのある行)の頭に記号を付ける。全部に付いていれば外す */
function lines(value: string, start: number, end: number, action: "bullet" | "number" | "check" | "quote"): MdEdit {
  const from = value.lastIndexOf("\n", start - 1) + 1;
  // 選んだ終わりが行の頭なら、その行は含めない(行を丸ごと選ぶと、次の行の頭で終わる)
  const last = end > start && value[end - 1] === "\n" ? end - 1 : end;
  const nl = value.indexOf("\n", last);
  const to = nl === -1 ? value.length : nl;
  const rows = value.slice(from, to).split("\n");
  const filled = rows.filter((r) => r.trim() !== "");
  const mark = LINE_MARK[action];
  const remove = filled.length > 0 && filled.every((r) => mark.test(r));
  let n = 0;
  const out = rows.map((r) => {
    // 何行か選んだ時は、空の行に記号を付けない(1行だけの時は、空でも付けて書き始められるようにする)
    if (rows.length > 1 && r.trim() === "") return r;
    if (remove) return r.replace(mark, "");
    const body = action === "quote" ? r : r.replace(ANY_LIST, "");
    n += 1;
    const head = action === "bullet" ? "- " : action === "check" ? "- [ ] " : action === "number" ? `${n}. ` : "> ";
    return head + body;
  });
  const block = out.join("\n");
  const next = value.slice(0, from) + block + value.slice(to);
  // 1行なら行の終わりにカーソルを置いて続けて打てるように。何行かなら、その行を選んだままにする
  return rows.length === 1 ? { value: next, start: from + block.length, end: from + block.length } : { value: next, start: from, end: from + block.length };
}

export function applyMd(action: MdAction, value: string, start: number, end: number): MdEdit {
  const s = Math.max(0, Math.min(start, end, value.length));
  const e = Math.min(value.length, Math.max(start, end));
  if (action === "bold") return wrap(value, s, e, "**");
  if (action === "code") {
    const sel = value.slice(s, e);
    if (!sel.includes("\n")) return wrap(value, s, e, "`");
    // 何行かのコードは囲み(```)にする。前後が行の途中なら、改行を足して囲みを行に置く
    const before = s > 0 && value[s - 1] !== "\n" ? "\n" : "";
    const after = e < value.length && value[e] !== "\n" ? "\n" : "";
    const open = `${before}\`\`\`\n`;
    const next = value.slice(0, s) + open + sel + "\n```" + after + value.slice(e);
    return { value: next, start: s + open.length, end: s + open.length + sel.length };
  }
  if (action === "link") {
    const sel = value.slice(s, e);
    // URL を選んでいたら、名前を書く所([])にカーソルを置く。文字を選んでいたら、URL の所を選んで貼れるようにする
    if (/^https?:\/\/\S+$/.test(sel)) {
      const next = `${value.slice(0, s)}[](${sel})${value.slice(e)}`;
      return { value: next, start: s + 1, end: s + 1 };
    }
    const url = "https://";
    const next = `${value.slice(0, s)}[${sel}](${url})${value.slice(e)}`;
    const at = s + sel.length + 3;
    return { value: next, start: at, end: at + url.length };
  }
  return lines(value, s, e, action);
}

/**
 * AI に渡す、画面で効く書き方の一覧(#806)。add_comment・complete_task・ask_human・create_task の説明に添える。
 * 効かない書き方(HTML・脚注)を書くと、人間の画面に記号のまま出るため
 */
export const MD_HELP =
  "書式(#806): 人間の画面は Markdown の一部を読む。効くのは **太字**・*斜体*・~~取り消し~~・`コード`・```囲み```・「- 」と「1. 」の箇条書き(字下げで入れ子)・「- [ ] 」のチェック欄・「> 」の引用・「---」の区切り線・「#」の見出し・「|」の表・[名前](URL) のリンク・タスクの番号(#616)。HTML と画像の埋め込みは効かない(HTML は文字のまま出る。画像はリンクになる)。リンクは [言葉](URL) の形で書く(URL をそのまま書くと、リンクになるのは半角の文字の所まで。日本語を含む URL は開けない。#1513)";

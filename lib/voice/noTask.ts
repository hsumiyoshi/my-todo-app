/**
 * 1日のまとめに付ける「(タスク無し)」の印(#1215・#1716)。
 * まだタスクになっていない物の行に付ける。週1回の見直しで、プライベートAI と事業AI が、その行だけを拾う。
 *
 * 印の決まりは、初め docs と道具の説明にだけ書いた。3日続けて、印は1つも付かなかった(#1716)。
 * 聞き取りAI は道具を scripts/voice-mcp.mjs で呼ぶので、道具の説明を見ない。docs の決まりは、長く続く会話の中で読み落としたと見る。
 * そこで、書く時に必ず目に入る2か所に置く: 材料の返事(DAY_DIGEST_RULES)と、足りない時の断り(noTaskProblem)。
 * データベースに触れない(画面からも使う)
 */
export const NO_TASK_MARK = "(タスク無し)";
/** 印を付ける行が無い日に、最後に書く1行。付け忘れと見分けるため */
export const NO_TASK_NONE = "(タスク無し)の行は無し";

/** 箇条書きの記号と空白を除いた、行の中身 */
const bare = (line: string) => line.replace(/^[\s\-*・•]+/, "").trim();
/** 「なし」「ありません」と書いても、同じ1行として読む(印の付いた物と取り違えない) */
const isNone = (line: string) => /^\(タスク無し\)の行は、?(無し|なし|無い|ない|ありません)。?$/.test(bare(line));
const isMarked = (line: string) => !isNone(line) && bare(line).startsWith(NO_TASK_MARK) && bare(line).length > NO_TASK_MARK.length;

/** 1日のまとめの書き方。材料(voice_digest_context の kind=day)の返事に添える */
export const DAY_DIGEST_RULES: readonly string[] = [
  "誰と何を話したか・決めた事・起票した事・持ち越した事を、5〜10行で書く。金額・番号・パスワードは書き写さない",
  `持ち越した事のうち、まだタスクにしていない物は、1つを1行にして、行の頭に「${NO_TASK_MARK}」と付ける(かっこは半角)。例: まだ決まっていない案・いつかやりたい事・会った人やもらった物。話しただけの事は「会話で出た」と書く`,
  `付ける行が1つも無い日は、最後に「${NO_TASK_NONE}」と1行書く。印も、この1行も無いまとめは、受け付けない`,
  "持ち場ごとの引き継ぎ(voice_add_handoff)は、もう書かない",
];

/** 1日のまとめに、印の行か「行は無し」の1行があるか。足りなければ、書き直し方を返す */
export function noTaskProblem(text: string): string | null {
  const lines = text.split("\n");
  const marked = lines.some(isMarked);
  const none = lines.some(isNone);
  if (marked && none) return `「${NO_TASK_MARK}」を付けた行があるのに、「${NO_TASK_NONE}」とも書いてあります。どちらかにしてください`;
  if (!marked && !none)
    return (
      `1日のまとめに、「${NO_TASK_MARK}」の印がありません。持ち越した事を見直してください。` +
      `まだタスクにしていない物は、1つを1行にして、行の頭に「${NO_TASK_MARK}」と付けます(かっこは半角。例「${NO_TASK_MARK}会話で出た: 〜」)。` +
      `1つも無い日だけ、最後に「${NO_TASK_NONE}」と1行書きます`
    );
  if (forHuman(text) === "") return "まとめを書いてください";
  return null;
}

/** 人間の画面に出す文。「行は無し」の1行は AI どうしの連絡なので、除く */
export function forHuman(text: string): string {
  return text
    .split("\n")
    .filter((l) => !isNone(l))
    .join("\n")
    .trim();
}

/**
 * 報告の書き方の決まり(#653)。
 * 人間(Haruki)は、AI の報告をスマホで読む。前のやり取りを覚えていない事も、疲れている事もある。
 * 2026年11月12日に、報告が続けて差し戻された(「よくわからない、なにをやればいいのか簡潔に教えて」
 * 「詳しく長く書いてもいいんだけど、分かりやすく書いて欲しい」「何を決めればいいの?」)。
 * 書き直した報告に、人間は「このフォーマットはわかりやすい。MCP でこのルールを強制するよう記載して」と答えた。
 * その形を、MCP を使う AI の全部が、報告を書く前に読む場所(complete_task の説明・作業指示書)に載せる。
 * 機械で確かめられる2つ(頭の「何の話か」と「あなたの分」)は、complete_task が確かめ、足りなければ受け付けない。
 * 画面とテストからも読むので、ほかの物に頼らない
 */

/** 報告の頭に置く見出しの言葉。complete_task が、この言葉を頭の近くに探す */
export const REPORT_TOPIC_LABEL = "何の話か";
/** 人間のやる事・決める事を書く所の言葉。無い時も「あなたの分は、ありません」と書く */
export const REPORT_PART_LABEL = "あなたの分";
/** 「何の話か」を、頭からこの字数までに書く(短い前置きは置いてよい) */
export const REPORT_TOPIC_WITHIN = 200;

/** どの報告にも要る決まり */
export const REPORT_RULES_ALWAYS: string[] = [
  "読み手は、前のやり取りを覚えていない。疲れている事もある。スマホで読む。その前提で書く",
  "全体の長さは問わない。分かりやすさを先にする(一文は短く切る)",
  `最初に「${REPORT_TOPIC_LABEL}」を書く。何の件か・どこまで済んだか`,
  `人間のやる事・決める事は「${REPORT_PART_LABEL}」に、1つずつ分けて書く。無ければ「${REPORT_PART_LABEL}は、ありません」と書く`,
  "AI が作った呼び名や略語を、説明なしで使わない。ふつうの言葉で言い直す",
];

/** 決める事のある報告に足す決まり(#1625)。押して返せる選択肢を、報告と一緒に渡す */
export const REPORT_RULES_DECISIONS =
  "決める事は、complete_task の decisions にも、選択肢を付けて渡す。人間は文を打たずに押して返す(返事は「1ア 2イ」の短い形で届く)";

/** 人間の手が要る報告(作業・確認・判断を頼む時)に足す決まり */
export const REPORT_RULES_HANDS_ON: string[] = [
  "「なぜ、あなたの手が要るのか」を書く",
  "手順は1つずつ、「打つ物・押す物 → 何をする行か → 何が見えれば成功か」を並べる",
  "「終わると、何が出来るようになるか」を書く",
  "「途中で止まった時」を、「見えた物 → やる事」の表で書く",
  "「心配しなくていい事」「やらなくていい事」を書く",
];

/** complete_task の説明に足す文(1段落) */
export const REPORT_RULES_BRIEF =
  `【報告の書き方(人間が決めた。#653)】${REPORT_RULES_ALWAYS.map((r, i) => `(${i + 1}) ${r}`).join(" ")}` +
  ` 人間の手が要る報告には、次も書く: ${REPORT_RULES_HANDS_ON.join(" / ")}。` +
  `${REPORT_RULES_DECISIONS}。` +
  `結果を伝えるだけの報告は、「${REPORT_TOPIC_LABEL}」→ 結果 →「${REPORT_PART_LABEL}は、ありません」の短い形でよい。` +
  `頭に「${REPORT_TOPIC_LABEL}」が無い報告と、「${REPORT_PART_LABEL}」が無い報告は、受け付けない(書き直して、もう一度呼ぶ)。`;

/** 作業指示書(get_briefing)に載せる段 */
export function reportRulesMarkdown(): string {
  let md = `\n## 報告の書き方(人間が決めた。#653)\n`;
  md += `complete_task の report は、次の決まりで書く。人間は、報告をスマホで読む。\n`;
  REPORT_RULES_ALWAYS.forEach((r, i) => (md += `${i + 1}. ${r}\n`));
  md += `人間の手が要る報告(作業・確認・判断を頼む時)には、次も書く。\n`;
  REPORT_RULES_HANDS_ON.forEach((r) => (md += `- ${r}\n`));
  md += `${REPORT_RULES_DECISIONS}。\n`;
  md += `結果を伝えるだけの報告は、「${REPORT_TOPIC_LABEL}」→ 結果 →「${REPORT_PART_LABEL}は、ありません」の短い形でよい。\n`;
  md += `頭に「${REPORT_TOPIC_LABEL}」が無い報告と、「${REPORT_PART_LABEL}」が無い報告は、complete_task が受け付けない。\n`;
  md += `ask_human の質問とコメントも、1・2・5 を守り、決めてほしい事を先に、1つずつ書く。\n`;
  return md;
}

/**
 * 報告の形で、機械で確かめられる所を見る。足りない所を、直し方つきで返す(無ければ [])。
 * - 頭(初めの REPORT_TOPIC_WITHIN 字)に「何の話か」が有るか
 * - どこかに「あなたの分」が有るか
 */
export function reportProblems(report: string): string[] {
  const text = report.trim();
  const out: string[] = [];
  if (!text.slice(0, REPORT_TOPIC_WITHIN).includes(REPORT_TOPIC_LABEL)) {
    out.push(`頭に「${REPORT_TOPIC_LABEL}」が有りません。最初に「${REPORT_TOPIC_LABEL}」の見出しを置き、何の件か・どこまで済んだかを書いてください`);
  }
  if (!text.includes(REPORT_PART_LABEL)) {
    out.push(`「${REPORT_PART_LABEL}」が有りません。人間のやる事・決める事を「${REPORT_PART_LABEL}」に1つずつ書いてください。無ければ「${REPORT_PART_LABEL}は、ありません」と書いてください`);
  }
  return out;
}

/** complete_task が返す、受け付けない時の文 */
export function reportRejection(problems: string[]): string {
  return (
    `報告を受け付けませんでした。書き方の決まり(#653)に、足りない所があります。タスクは作業中のままです。書き直して、もう一度 complete_task を呼んでください。\n` +
    problems.map((p) => `- ${p}`).join("\n") +
    `\n決まりの全部は、complete_task の説明と、get_briefing の「報告の書き方」に有ります。読み手は、前のやり取りを覚えていない人間です`
  );
}

/**
 * 報告の書き方の決まり(#653)。
 * 人間(Haruki)は、AI の報告をスマホで読む。前のやり取りを覚えていない事も、疲れている事もある。
 * 2026年11月12日に、報告が続けて差し戻された(「よくわからない、なにをやればいいのか簡潔に教えて」
 * 「詳しく長く書いてもいいんだけど、分かりやすく書いて欲しい」「何を決めればいいの?」)。
 * 書き直した報告に、人間は「このフォーマットはわかりやすい。MCP でこのルールを強制するよう記載して」と答えた。
 * その形を、MCP を使う AI の全部が、報告を書く前に読む場所(complete_task の説明・作業指示書)に載せる。
 * 機械で確かめられる2つ(頭の「何の話か」と「あなたの分」)は、complete_task が確かめ、足りなければ受け付けない。
 *
 * 2026年12月27日に、答えやすくする決まりを足した(#1742)。決まりを入れた後も、「何するタスク?」「決めることの背景・内容が
 * よくわからない」「表がよく分からない」「すぐ決められない」と返されていた。確かめる物に、何のため・表の欄の長さ・
 * 決める事の背景・決めないとどうなるか を足した。
 * 画面とテストからも読むので、データベースに触れない
 */
import { cellEm, tableCells } from "./mdTable";
import type { Decision } from "./reportDecisions";

/** 報告の頭に置く見出しの言葉。complete_task が、この言葉を頭の近くに探す */
export const REPORT_TOPIC_LABEL = "何の話か";
/** 人間のやる事・決める事を書く所の言葉。無い時も「あなたの分は、ありません」と書く */
export const REPORT_PART_LABEL = "あなたの分";
/** 「何の話か」を、頭からこの字数までに書く(短い前置きは置いてよい) */
export const REPORT_TOPIC_WITHIN = 200;
/** 表の1つの欄の上限(全角の字数)。2列の表が、スマホの幅で2行に収まる長さ */
export const TABLE_CELL_MAX = 30;

/** どの報告にも要る決まり */
export const REPORT_RULES_ALWAYS: string[] = [
  "読み手は、前のやり取りを覚えていない。疲れている事もある。スマホで読む。その前提で書く",
  "全体の長さは問わない。分かりやすさを先にする(一文は短く切る)",
  `最初に「${REPORT_TOPIC_LABEL}」を書く。何のためのタスクかを1文で書き(大きな目的とのつながりも)、何の件か・どこまで済んだかを続ける`,
  `人間のやる事・決める事は「${REPORT_PART_LABEL}」に、1つずつ分けて書く。無ければ「${REPORT_PART_LABEL}は、ありません」と書く`,
  "AI が作った呼び名や略語を、説明なしで使わない。ふつうの言葉で言い直す。計画の中の1件は「段」でなく「タスク」と書く(例「残りのタスク2件」)",
  `表は、短い言葉を比べる時だけ使う(1つの欄は${TABLE_CELL_MAX}字まで)。長い文は表に入れず、箇条書きにする`,
  "話が題名から変わったら、題名も直す。人間が書いた題名は AI が変えられないので、新しい題名の案を title_idea に付ける(人間が1回押すと直る)",
];

/** 人間に決めてもらう時の決まり(#1742)。報告にも質問にも要る */
export const REPORT_RULES_DECIDING: string[] = [
  "決める事には、背景(なぜ決める事になったか)と、決めないとどうなるかを書く",
  "今決めなくても進む事は、聞かない。いつ決めるかだけを書く",
];

/** 決める事のある報告に足す決まり(#1625)。押して返せる選択肢を、報告と一緒に渡す */
export const REPORT_RULES_DECISIONS =
  "決める事は、complete_task の decisions にも、選択肢・背景(background)・決めないとどうなるか(if_undecided)を付けて渡す。人間は文を打たずに押して返す(返事は「1ア 2イ」の短い形で届く)";

/** 人間の手が要る報告(作業・確認・判断を頼む時)に足す決まり */
export const REPORT_RULES_HANDS_ON: string[] = [
  "「なぜ、あなたの手が要るのか」を書く",
  "手順は1つずつ、「打つ物・押す物 → 何をする行か → 何が見えれば成功か」を並べる",
  "「終わると、何が出来るようになるか」を書く",
  "「途中で止まった時」を、「見えた物 → やる事」の組で書く(短ければ表、長ければ箇条書き)",
  "「心配しなくていい事」「やらなくていい事」を書く",
];

/** complete_task が受け付けない報告 */
export const REPORT_REFUSED: string[] = [
  `頭に「${REPORT_TOPIC_LABEL}」が無い`,
  `「${REPORT_PART_LABEL}」が無い`,
  "何のためのタスクかの1行(purpose)が、まだどこにも無い",
  `表の1つの欄が${TABLE_CELL_MAX}字より長い`,
  "decisions に、背景か、決めないとどうなるかが無い",
  "decisions に、決めなくても何も起きない事が有る",
  "計画の中の1件を「段」と書いている(「タスク」と書く)",
];

/** ask_human の説明に足す文。質問も、機械で確かめられる2つ(何のため・表の欄の長さ)を確かめる */
export const QUESTION_RULES_BRIEF =
  `【質問の書き方(人間が決めた。#653・#1742)】質問文は、前のやり取りを覚えていない人間がスマホで読む前提で書く。最初に何の話かを書き、決めてほしい事を先に、1つずつ書く。AI が作った呼び名を、説明なしで使わない。` +
  `${REPORT_RULES_DECIDING.join("。")}。表の1つの欄は${TABLE_CELL_MAX}字までにし、長い文は箇条書きにする。` +
  `計画の中の1件は「段」でなく「タスク」と書く。` +
  `何のためのタスクかの1行(purpose)がまだどこにも無い質問・表の欄が長い質問・計画の中の1件を「段」と書いた質問は、受け付けない(書き直して、もう一度呼ぶ)。`;

/** complete_task の説明に足す文(1段落) */
export const REPORT_RULES_BRIEF =
  `【報告の書き方(人間が決めた。#653)】${REPORT_RULES_ALWAYS.map((r, i) => `(${i + 1}) ${r}`).join(" ")}` +
  ` 人間の手が要る報告には、次も書く: ${REPORT_RULES_HANDS_ON.join(" / ")}。` +
  `人間に決めてもらう時は、次も守る: ${REPORT_RULES_DECIDING.join(" / ")}。` +
  `${REPORT_RULES_DECISIONS}。` +
  `結果を伝えるだけの報告は、「${REPORT_TOPIC_LABEL}」→ 結果 →「${REPORT_PART_LABEL}は、ありません」の短い形でよい。` +
  `次の報告は受け付けない(書き直して、もう一度呼ぶ): ${REPORT_REFUSED.join(" / ")}。`;

/** 作業指示書(get_briefing)に載せる段 */
export function reportRulesMarkdown(): string {
  let md = `\n## 報告の書き方(人間が決めた。#653)\n`;
  md += `complete_task の report は、次の決まりで書く。人間は、報告をスマホで読む。\n`;
  REPORT_RULES_ALWAYS.forEach((r, i) => (md += `${i + 1}. ${r}\n`));
  md += `人間の手が要る報告(作業・確認・判断を頼む時)には、次も書く。\n`;
  REPORT_RULES_HANDS_ON.forEach((r) => (md += `- ${r}\n`));
  md += `人間に決めてもらう時は、次も守る(#1742)。\n`;
  REPORT_RULES_DECIDING.forEach((r) => (md += `- ${r}\n`));
  md += `${REPORT_RULES_DECISIONS}。\n`;
  md += `結果を伝えるだけの報告は、「${REPORT_TOPIC_LABEL}」→ 結果 →「${REPORT_PART_LABEL}は、ありません」の短い形でよい。\n`;
  md += `次の報告は、complete_task が受け付けない。\n`;
  REPORT_REFUSED.forEach((r) => (md += `- ${r}\n`));
  md += `ask_human の質問とコメントも、1・2・5・6 を守り、決めてほしい事を先に、1つずつ書く。背景と、決めないとどうなるかも書く。\n`;
  return md;
}

/**
 * 報告の形で、機械で確かめられる所を見る。足りない所を、直し方つきで返す(無ければ [])。
 * - 頭(初めの REPORT_TOPIC_WITHIN 字)に「何の話か」が有るか
 * - どこかに「あなたの分」が有るか
 * - 表の欄が、長すぎないか(#1742)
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
  return [...out, ...tableProblems(text), ...stepWordProblems(text)];
}

/**
 * 計画の中の1件を「段」と書いていないか(#1793)。
 * 人間は「残り2段」を読んで、タスク1件の事か、もっと大きなまとまりの事か迷った。計画の中の1件は「タスク」と書く。
 * 「段1・段2」(作る順の大きな区切り)も、同じ迷いになるので断る。
 * 階段・段落・棚の2段目などは断らない。「」と ` の中は、題名や人の言葉の引用なので見ない
 */
const STEP_WORDS: RegExp[] = [
  /(?:残り(?:の)?|あと|全部で|全)\s*\d+\s*段(?![階落取差々目])/u,
  /\d+\s*段(?:の?うち|が済|は済|を済)/u,
  /(?:次|前|後ろ|今週|今日|済んだ|残り|計画|止まっている|動ける|始められる)の?段(?![階落取差々])/u,
  /(?<![一-龠々])段[がは]\s*\d+\s*(?:つ|件|個)/u,
  /(?<![一-龠々])段\s*\d+(?!\s*[階段落])/u,
];
export function stepWordProblems(text: string): string[] {
  const plain = text.normalize("NFKC").replace(/「[^」]*」|『[^』]*』|`[^`]*`/gu, "「」");
  const hit = STEP_WORDS.map((r) => r.exec(plain)?.[0]).find(Boolean);
  return hit
    ? [`「${hit}」の「段」は、タスク1件の事か、もっと大きなまとまりの事かが、人間に伝わりません(#1793)。計画の中の1件なら「タスク」と書いてください(例「残りのタスク2件」「次のタスク」)。作る順の区切りなら「1つ目に作る物」のように書いてください`]
    : [];
}

/** 表の欄が長すぎないか(#1742)。長い欄が何個あっても、いちばん長い物で1つだけ返す */
export function tableProblems(text: string): string[] {
  const long = tableCells(text).filter((c) => cellEm(c) > TABLE_CELL_MAX);
  if (long.length === 0) return [];
  const worst = long.reduce((a, b) => (cellEm(b) > cellEm(a) ? b : a));
  return [
    `表の欄が長すぎます(${TABLE_CELL_MAX}字を超えた欄が${long.length}個。例「${worst.slice(0, 20)}…」)。表は、短い言葉を比べる時だけ使います。長い文は、表の外に箇条書きで書いてください`,
  ];
}

/** 「決めないとどうなるか」が、「特になし」「何も変わらない」だけか。今決めなくても進む事の印 */
const NOTHING_HAPPENS = /^(特に|とくに|何も|なにも|今は|当面は?|しばらくは?)*(問題|影響|支障)?(は|が)?(起き|起こら|起こり|困ら|困り|変わら|変わり|止まら|止まり|あり)?(無い|ない|無し|なし|ません)$/u;

/** 決める事に、背景と、決めないとどうなるかが有るか。決めなくても何も起きない事を聞いていないか(#1742) */
export function decisionProblems(decisions: readonly Decision[]): string[] {
  return decisions.flatMap((d, i) => {
    const at = `decisions の${i + 1}つ目「${d.ask}」`;
    const out: string[] = [];
    out.push(...stepWordProblems([d.ask, d.background, d.undecided, ...d.options].filter(Boolean).join("\n")).map((p) => `${at}: ${p}`));
    if (!d.background) out.push(`${at}に、背景が有りません。なぜ決める事になったかを、background に1行で書いてください`);
    if (!d.undecided) out.push(`${at}に、決めないとどうなるかが有りません。if_undecided に1行で書いてください`);
    else if (NOTHING_HAPPENS.test(d.undecided.normalize("NFKC").replace(/[\s。、.]/gu, ""))) {
      out.push(`${at}は、決めなくても進む事です(「${d.undecided}」)。今は聞かずに decisions から外し、いつ決めるかだけを報告に書いてください`);
    }
    return out;
  });
}

/** 何のためのタスクかの1行が、どこにも無い時の文(#1742) */
export const PURPOSE_PROBLEM =
  "何のためのタスクかが、まだどこにも有りません。purpose に、終わると何に役立つかを1行で書いてください(大きな目的とのつながりが分かるように)";

/** complete_task が返す、受け付けない時の文 */
export function reportRejection(problems: string[]): string {
  return (
    `報告を受け付けませんでした。書き方の決まり(#653・#1742)に、足りない所があります。タスクは作業中のままです。書き直して、もう一度 complete_task を呼んでください。\n` +
    problems.map((p) => `- ${p}`).join("\n") +
    `\n決まりの全部は、complete_task の説明と、get_briefing の「報告の書き方」に有ります。読み手は、前のやり取りを覚えていない人間です`
  );
}

/** ask_human が返す、受け付けない時の文(#1742) */
export function questionRejection(problems: string[]): string {
  return (
    `質問を受け付けませんでした。書き方の決まり(#653・#1742)に、足りない所があります。タスクは今のままです。書き直して、もう一度 ask_human を呼んでください。\n` +
    problems.map((p) => `- ${p}`).join("\n")
  );
}

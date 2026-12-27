/**
 * 話が題名からそれた時の決まり(#1743)と、報告に付ける「題名の案」「合流した元のタスク」の形。
 *
 * 2026年12月27日に、人間が案から「始める」「AI が動いて、1行で知らせる(閉じるのは人間)」「足りない2つの機能を作る」を選んだ。
 * - 話が変わったかは、話題でなく「終わりの形」で見る。話題で見ると、同じ物を決める話まで分かれ、タスクが増える
 * - 分ける前に、もう有るタスクを探す。同じ目的のタスクが前の日から有るのに、別のタスクで設計を始めた事があった
 * - AI は毎回聞かずに動く。題名と分け方は後から戻せる。閉じる事だけは人間が押す
 *
 * 画面とテストからも読むので、データベースに触れない
 */

/** 題名の案の上限。一覧とスマホの見出しで、2行に収まる長さ */
export const TITLE_IDEA_MAX = 60;
/** 1つの報告に付けられる、合流した元のタスクの数 */
export const MERGED_MAX = 10;

/** 終わりの形が変わった時に、上から見て1つ選ぶ */
export const TOPIC_CHOICES: string[] = [
  "同じ終わりの形のタスクが、もう有る → 合流する",
  "前の話は済んだか、やめた → 同じタスクで続けて、題名を直す",
  "前の話も、まだ残っている → 分ける。人間が今話している方を元のタスクに残し、止まった方を新しいタスクに出す",
];

/** どれを選んでも守る事 */
export const TOPIC_KEEP: string[] = [
  "作る前: 同じ終わりの形のタスクを list_tasks で探す。1つの返事から、いくつも作らない",
  "作る時: 終わりの形を1つ書く。元のタスクの番号と、「何が決まれば元が進むか」を1行書く",
  "分ける時: 両方に相手の番号を書く。新しい方の頭に、経緯・決まった事・まだ決めていない事を1行ずつ書く",
  "合流する時: 結論・まだ決めていない事・ページのリンクを合流先に写す。元のタスクには「続きは #番号」と書き、その後は合流先だけに書く",
];

/** 動き方。人間が選んだ「AI が動いて、1行で知らせる」 */
const TOPIC_ACT = "AI が先に動き、何をしたかを人間に1行で知らせる。案を出して待たない。閉じるのは、人間だけ";
/** 報告の2つの欄の使い方 */
const TOPIC_FIELDS =
  "人間が書いた題名は AI が変えられないので、complete_task の title_idea に新しい題名を渡す(人間が1回押すと直る)。" +
  "合流先の報告では、merged_from に元のタスクの番号を渡す(人間が1回押すと、まとめて完了になる)";

/** create_task と complete_task の説明に足す文(1段落) */
export const TOPIC_RULES_BRIEF =
  `【話が題名からそれた時(人間が決めた。#1743)】話が変わったかは、話題でなく「終わりの形」で見る。同じなら分けない。変わった時は、上から見て1つ選ぶ: ` +
  `${TOPIC_CHOICES.map((c, i) => `(${i + 1}) ${c}`).join(" ")}。${TOPIC_ACT}。${TOPIC_KEEP.join(" / ")}。${TOPIC_FIELDS}。`;

/** 作業指示書(get_briefing)に載せる段 */
export function topicRulesMarkdown(): string {
  let md = `\n## 話が題名からそれた時(人間が決めた。#1743)\n`;
  md += `話が変わったかは、話題でなく「終わりの形」で見る。同じなら分けない。変わった時は、上から見て、当てはまる物を1つ選ぶ。\n`;
  TOPIC_CHOICES.forEach((c, i) => (md += `${i + 1}. ${c}\n`));
  md += `${TOPIC_ACT}。\n`;
  TOPIC_KEEP.forEach((c) => (md += `- ${c}\n`));
  md += `${TOPIC_FIELDS}。\n`;
  return md;
}

/** 報告の記録に一緒に残す物。merged はタスクの id。空の並びは「前の報告で合流した物も、もう出さない」 */
export interface Tidy {
  titleIdea?: string;
  merged?: string[];
}

/** 題名の案を確かめる。形が違えば、直し方の文を返す(報告は受け付けない) */
export function parseTitleIdea(input: unknown): { title: string | null } | { error: string } {
  if (input === undefined || input === null) return { title: null };
  if (typeof input !== "string" || !input.trim()) return { error: "title_idea は、新しい題名を文字で渡してください。題名を変えない時は付けません" };
  const title = input.trim();
  if (/[\r\n]/.test(title)) return { error: "title_idea は1行で書いてください" };
  if ([...title].length > TITLE_IDEA_MAX) return { error: `title_idea は${TITLE_IDEA_MAX}字までです(今は${[...title].length}字)` };
  return { title };
}

/** データベースに残した物を読む。形の違う物は捨てる(古い記録で、画面を壊さない) */
export function readTidy(input: unknown): Tidy {
  const v = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const merged = Array.isArray(v.merged) ? v.merged.filter((x): x is string => typeof x === "string" && !!x) : [];
  return {
    ...(typeof v.titleIdea === "string" && v.titleIdea ? { titleIdea: v.titleIdea } : {}),
    ...(merged.length || (Array.isArray(v.merged) && v.merged.length === 0) ? { merged } : {}),
  };
}

/** 画面に出す形。もう直した題名と、もう閉じたタスクは入れない */
export interface TidyView {
  titleIdea: string | null;
  merged: { id: string; seq: number | null; title: string }[];
}

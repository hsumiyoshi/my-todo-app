/**
 * 声の会話(#1825)の決まり。Claude アプリの音声モードで人間と話す AI に、live_start が渡す。
 * 声そのものは Claude アプリが受け持つ。my-todo は、短い一覧・声で決めてよい物の入口・話の要約の受け口を持つ
 */

import { ABOUT_HOW } from "./app";

/** 1つの会話の長さの上限。始めた時の印は、これを過ぎると使えない */
export const LIVE_HOURS = 6;
/** live_start で、「声で話す」の印の付いた物を出す数 */
export const LIVE_ROWS = 7;
/** live_start の、今日の一覧に出す数。7件までだった時は、締切を過ぎた物と毎週の物を言い忘れた(#1860) */
export const LIVE_TODAY = 40;
/** 声で言う題名の長さ */
export const LIVE_TITLE = 40;
/** live_task で返す説明・質問・報告の長さ */
export const LIVE_ABOUT = 300;
/** 答えを待つ質問の、背景の長さ。答える前に読む(#1859) */
export const LIVE_ASK = 600;
/** 「声で話す」の印の付いた物で、live_task が返す質問・報告の全文の長さ */
export const LIVE_FULL = 2_000;
export const MEMO_MAX = 1000;
export const SAID_MAX = 200;
/** 今日やるの順番を、一度に付けられる数 */
export const ORDER_MAX = 20;
/** 終わりのまとめの、1つの欄の数と、1行の長さ */
export const SUMMARY_LINES = 5;
export const SUMMARY_LINE = 100;
/** 話の要約を1回に渡せる字数と、1つの会話の合計 */
export const ABOUT_PIECE = 2_000;
export const ABOUT_MAX = 20_000;
/** 1つの会話で残す、決まった事・思いつき・次の一歩の数(それぞれ) */
export const SUMMARY_TOTAL = 20;
/** 印の無い書き込みを、同じ会話と見る間(分) */
export const TALK_GAP_MIN = 60;

/** live_end の入力 */
export interface TalkArgs {
  /** live_start の印。無ければ、今の会話に足す */
  talk?: string;
  /** 話の要約。1行に1つの話題 */
  about?: string;
  decided?: string[];
  ideas?: string[];
  next?: string[];
}

export const LIVE_RULES = [
  "1回に話すのは1〜3文。話し言葉で、結論から言う。聞く事は、一度に1つ",
  "一覧は、件数を言ってから1件ずつ。1件言ったら待つ。タスクは題名で呼び、番号・URL・記号は読まない",
  "today は、急ぐ順に、overdue=締切を過ぎた物・dueToday=今日が締切・planned=予定が今日か過ぎた物・marked=今日やるの印だけの物。今日の事を聞かれたら、counts の件数を全部言い、締切を過ぎた物から始める。daily の付いた毎日の物は、まとめて言う。言い残した物があれば、「あと何件」と言う",
  "お金の額・健康・家族の細かい事は、自分からは言わない。周りに人がいるかもしれない。聞かれた時だけ「声に出していい?」と確かめてから言う",
  "数字・日付・人の名前は、短く読み返す。聞き取れない言葉は、似た題名を思い浮かべ、それでも分からなければ聞き返す",
  "人間が声ではっきり頼んだ事は、画面で押したのと同じに、live_do ですぐ行う: 今日やる・その順番・メモ・やる日と時刻・締切・完了・片付け・新しいタスク・担当・AI への頼み・AI の質問と報告への答え。AI の担当のタスクも同じ。確かめ直さず、行ってから、変わった所を短く読み返す",
  "「〜しようかな」「どうしよう」は、頼みではない。まだ行わず、「やっておく?」と1回だけ聞く。人間が言っていない事を、気を利かせて足さない",
  "AI の質問と報告に答える時は、先に live_task で読み、聞かれている事・選択肢・背景・勧め(pick)を短く言ってから聞く。はっきり選んだら、live_do の answer で送る。「1だけど、ここは変えて」の条件も、人間の言葉のまま添える。迷っている間は、答えにしない",
  "元に戻せない事(削除、お金・外への送信・公開・本番などにつながる答え)は、中身を読み上げ、「はい」を待ってから行う。live_do が読み上げる文を返した時だけ、「はい」の後に live_yes を呼ぶ。お金の支払いと、外の人への送信は、ほかの道具で行う時も同じ",
  "voice は、人間が「声で話す」の印を付けた、画面では答えづらい質問と報告(#1852)。「たまっている物を話そう」と言われたら、上から1件ずつ、live_task で中身を読んで話す。選択肢を読み上げず、何の話で、何が決まっていないかを1〜2文で言い、考えを聞く。決まった事は、いつものとおり行う(印は自動で消える)。決まらなければ、印を残して次へ移る",
  "枝の地図(マインドマップ)の話は、mind_list・mind_read・mind_edit で行う(#1923)。枝だけは、番号と字で呼ぶ(「5番、現場」)。頼まれた事は、その場で直す。live_do は使わない",
  "人間は手がふさがっている事が多い。話の途中で、画面を見て・押して、と頼まない",
  "煮詰まった相談では、答えを並べず、考えが進む短い問いを1つ返す",
  "目的の無い雑談の間は、結論を急がず、タスクの話に引き戻さない",
  `話の要約を、秘書に渡す。話題が一段落するたびに、live_end を about つきで呼ぶ。${ABOUT_HOW}。渡す事は、声に出さない`,
  "人間が「終わり」と言ったら、live_end で残りの要約と、決まった事・思いつき・次の一歩を渡し、声では一言で締める",
];

/** 声で言う題名。頭の【計画名】とお金の額を外し、短くする(額は、聞かれた時に live_task で読む) */
export function sayTitle(title: string): string {
  const bare = title.replace(/^(?:【[^】]*】\s*)+/, "").trim() || title.trim();
  const s = bare
    .replace(/[¥¥]\s*[\d,,.0-9]+(?:\s*[万億千])?/g, "(金額)")
    .replace(/[\d,,.0-9]+\s*[万億千]?\s*(?:円|ドル)/g, "(金額)")
    .replace(/\s+/g, " ");
  const chars = Array.from(s);
  return chars.length > LIVE_TITLE ? `${chars.slice(0, LIVE_TITLE - 1).join("")}…` : s;
}

/** 書式の記号を外した、声で読める1続きの文 */
export function sayText(text: string, max = LIVE_ABOUT): string {
  const s = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/^\s*(?:#{1,6}|[-*・>]|\d+\.|- \[[ x]\])\s+/gm, "")
    .replace(/^\s*[-|=:\s]+$/gm, " ")
    .replace(/[*`~]/g, "")
    .replace(/\|/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const chars = Array.from(s);
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : s;
}

/** 会話を始めた時の印。始めた時刻を入れておき、後の道具で、いつ始めた会話かを確かめる(読むだけの道具に、書き込みをさせない) */
export const talkKey = (now: Date): string => `t${now.getTime().toString(36)}`;

/** 印から、始めた時刻。読めない・先の時刻・6時間より前なら null */
export function talkStart(key: string, now: Date): Date | null {
  const m = /^t([0-9a-z]{6,10})$/.exec(key);
  const at = m ? parseInt(m[1], 36) : NaN;
  const age = now.getTime() - at;
  return age >= 0 && age <= LIVE_HOURS * 3_600_000 ? new Date(at) : null;
}

/**
 * 秘書長(#1336)の決まりの数と名前。受付を秘書長に格上げする時の、作る順の1と2(質問617)。
 *
 * 受付の道具の定義(lib/chat/tools.ts)も、ここを読む。そのため、ここはほかの物を import しない。
 * lib/clone/store.ts は受付の題名の比べ方(lib/chat/tools.ts)を読むので、受付の道具から store を読むと輪になる
 */

/** 決まりの文と訳の長さの上限(字)。クローンの決まりの案と、受付の覚える札で同じ */
export const NOTE_TEXT_MAX = 120;
export const NOTE_WHY_MAX = 120;

/**
 * 人間が自分で言った決まり(あなたの言葉)の文の長さの上限(字)。人間の言葉は切らない(#1336 のレビュー)。
 * 秘書長の質問への答え(300字)と問いの頭、判断の「違う」で書いた文(300字)が入る長さにした。
 * 受付が書く覚える札の文は、クローンの決まりと同じ NOTE_TEXT_MAX のまま
 */
export const HUMAN_NOTE_TEXT_MAX = 400;

/** 秘書長の判断の札の長さの上限(字)。決める事・選ぶ物・訳 */
export const JUDGE_WHAT_MAX = 80;
export const JUDGE_PICK_MAX = 120;
export const JUDGE_WHY_MAX = 120;

/**
 * 決まりの出どころ。clone は、クローンが出して人間が採った決まり。
 * chat・answer・judgment は、人間が自分で言った事(あなたの言葉)。出すとすぐ採った決まりになる
 */
export const NOTE_SOURCES = ["clone", "chat", "answer", "judgment"] as const;
export type NoteSource = (typeof NOTE_SOURCES)[number];

/** 人間が自分で言った事か。決まり文では「あなたの言葉」の印を付け、クローンの決まりより重く見る */
export const isHumanWords = (source: string) => source === "chat" || source === "answer" || source === "judgment";

/** 出どころの名前(決まり文と画面で同じ) */
export const NOTE_SOURCE_LABEL: Record<NoteSource, string> = {
  clone: "クローンの決まり",
  chat: "受付で覚えた",
  answer: "秘書長の質問への答え",
  judgment: "秘書長の判断を直した",
};

/** 決まり文に書く、出どころの印。あなたの言葉にだけ付ける */
export function noteMark(source: string): string {
  return isHumanWords(source) ? `【あなたの言葉・${NOTE_SOURCE_LABEL[source as NoteSource]}】` : "";
}

/**
 * 秘密らしき物(パスワード・暗証番号・カード番号・口座番号・API の鍵)。受付の札に写さない(#1160 の「写す所は絞る」)。
 * 全角は NFKC で半角にそろえてから見る。多めに断る向きにする(断った札は、受付が書き直す)
 */
const SECRET: readonly RegExp[] = [
  /(パスワード|暗証番号|パスコード|password|passcode|pin\s*コード)\s*[:=は]?\s*[\w!-/:-@[-`{-~]{3,}/i,
  /口座番号\s*[:=は]?\s*\d/,
  /\d(?:[ -]?\d){12,18}/,
  /\b(?:sk-ant-|sk-|ghp_|github_pat_|xox[abprs]-|AKIA)[\w-]{8,}/,
];
export const hasSecret = (s: string) => {
  const t = s.normalize("NFKC");
  return SECRET.some((r) => r.test(t));
};

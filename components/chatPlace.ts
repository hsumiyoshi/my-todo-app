/**
 * 受付の窓(#1156・#1170)を、どこに置くかの決まり(#1178)。
 * 人間は「PC 版のチャットは、今日の予定みたいに右の列に入れては」と書いた。
 * 前は PC でも右側に重ねていて、AI 画面で開くと開発 AI の列に重なって見づらかった。
 *
 * - PC(幅 1180px 以上。今日の予定が右の列になる幅と同じ): 本文の右の列(pane)。本文を狭めて並べ、何にも重ねない
 * - それより狭い PC: これまでどおり右側に重ねる窓(drawer)。幅 1000px で列にすると、AI の列が1つ 130px ほどになり、頼む欄の字が折れた
 * - スマホ: 画面いっぱいの窓(sheet)
 *
 * 右の列は、今日の予定と1つの場所を分け合う。受付を開くと、今日の予定の列は細くたたむ。
 * 幅 1600px 以上の画面だけ、両方を並べる。1366px で受付を開くと、AI の列は1つ 220px だった(画面のテストで測った)。
 * 両方並べると、本文がさらに 208px 狭まり、AI の列は1つ 150px ほどになる(計算)
 */

/** 受付を右の列に置く幅。これより狭い PC は、右側に重ねる */
export const PANE_MQ = "(min-width: 1180px)";
/** 受付と今日の予定を、両方並べる幅 */
export const BOTH_MQ = "(min-width: 1600px)";

export type ChatPlace = "pane" | "drawer" | "sheet";

export function chatPlace(phone: boolean, roomy: boolean): ChatPlace {
  if (phone) return "sheet";
  return roomy ? "pane" : "drawer";
}

/** 受付が開いている間、今日の予定の右の列をたたんで、場所を譲るか */
export function railYields(chatOpen: boolean, both: boolean): boolean {
  return chatOpen && !both;
}

/**
 * タスクの窓(モーダル)を開いている間、秘書の窓をその上に出すか(#1564)。
 * 人間は「タスクモーダル開きながらでも秘書と会話したい」と書いた。前は、タスクの窓の暗い幕が秘書の窓に重なり、
 * 押すとタスクの窓が閉じた(スマホは、タスクの窓の下に隠れた)。
 * - PC(右の列・右の窓): いつも上に出す。タスクの窓は、秘書の窓の左に寄せて並べる(重ならない)
 * - スマホ(画面いっぱい): 後から開いた方を上にする。タスクの窓の「秘書に聞く」で開いた秘書は上。
 *   秘書の中の番号から開いたタスクは上(前からの形。閉じると秘書に戻る)
 */
export function chatOverModal(place: ChatPlace, modalOpen: boolean, openedOverModal: boolean): boolean {
  if (!modalOpen) return false;
  if (place !== "sheet") return true;
  return openedOverModal;
}

/**
 * どの画面からも開く秘書の窓(components/ChatDock.tsx)を出すか。
 * スマホの AI 画面はタブの秘書を使うので出さない。ただしタスクの窓の上に開いた時は出す(タブはタスクの窓の下に隠れる。#1564)
 */
export function showDock(open: boolean, phone: boolean, onAi: boolean, over: boolean): boolean {
  if (!open) return false;
  return !(phone && onAi) || over;
}

/** 秘書のタブで話の欄を広げるかを、端末に覚える鍵(#1590)。「上を出す」を押すと "0"、「広げる」を押すと "1" */
export const CHAT_WIDE_KEY = "todo:chat-wide";

/**
 * スマホの AI 画面の秘書のタブで、上の欄をしまって話の欄を広げるか(#1590)。
 * 人間は「スマホで AI の画面を開いて秘書を開くと、狭くて読みにくい」と書いた。
 * 上に今日やる・今日・AI の札・目標・AI のタブ・秘書の見出しが並び、話の欄は返事が1つ見える程度だった。
 * - 広げるのは、AI 画面の秘書のタブ(tab)だけ。PC の列・窓と、ほかの画面で開く窓(sheet)は前のまま
 * - 端末に覚えた値が "0"(「上を出す」を押した)の時だけ広げない。覚えていない時は広げる
 * しまうのは今日やる・今日・AI の札・定期の仕事の一覧・目標(app/globals.css)。
 * AI のタブと急ぎの知らせは残す(ほかの AI へ移れるように。急ぎを見落とさないように)
 */
export function chatWide(place: ChatPlace | "tab", stored: string | null): boolean {
  return place === "tab" && stored !== "0";
}

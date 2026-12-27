/**
 * 夜の決まり(#1748)の、画面でも使う部分。データベースに触らない。
 * 夜の0時〜朝7時に AI が書いた報告・質問・返信は、人間へ知らせず、朝7時にまとめて届ける。
 * 人間が決めた(2026年12月27日)。どの AI も同じ形にする。1人の AI だけが止めても、ほかの AI から届くと意味が無いため。
 * 11月12日の「夜の通知は止めなくて良い」を、人間が替えた物。AI の作業は夜も止めない(届ける時刻だけを変える)
 */

/** 夜の始まりと終わり(サーバーの時刻。本番は日本時間)。終わりは、朝のリマインドと同じ7時 */
export const NIGHT_FROM_HOUR = 0;
export const NIGHT_TO_HOUR = 7;

export interface Night {
  /** 夜の始まり(0時) */
  fromMs: number;
  /** 夜の終わり(7時)。この時刻は、もう夜ではない */
  untilMs: number;
}

/** その時刻が夜なら、その夜の始まりと終わり。昼なら null */
export function nightOf(ms: number): Night | null {
  const at = (hour: number) => {
    const d = new Date(ms);
    d.setHours(hour, 0, 0, 0);
    return d.getTime();
  };
  const night = { fromMs: at(NIGHT_FROM_HOUR), untilMs: at(NIGHT_TO_HOUR) };
  return ms >= night.fromMs && ms < night.untilMs ? night : null;
}

/** 次の夜の終わり(7時)。7時より前ならその日、7時からは次の日。「今夜は続ける」が効く終わりに使う */
export function nextNightEnd(ms: number): number {
  const d = new Date(ms);
  d.setHours(NIGHT_TO_HOUR, 0, 0, 0);
  if (d.getTime() <= ms) d.setDate(d.getDate() + 1);
  return d.getTime();
}

/**
 * 人間の書いた文が「今夜は続ける」と言っているか。行の頭にある時だけを数える
 * (「今夜は続けると書けばいい?」のように、文の途中で触れただけの物で、夜の決まりを外さない)。
 * 質問への答えと、続けての依頼は、頭に印が付いて残る(💬 回答: ・🔙 差し戻し: )
 */
export function saysKeepGoing(text: string): boolean {
  return text.split("\n").some((line) => /^(?:💬 回答: |🔙 差し戻し: )?今夜は、?(?:まだ)?続け(?:る|ます|たい|て(?:ください)?)(?:です|ね|よ|わ)?[。!！\s]*$/u.test(line.trim()));
}

/** 夜に来た質問の文の代わりに、タスクの行へ出す言葉 */
export const NIGHT_QUESTION = "質問: 朝7時に届きます";

/** 画面の帯に出す、今の夜の様子 */
export interface NightState {
  /** 夜の決まりを使うか(人間が「守り」の画面で切り替える) */
  on: boolean;
  /** 今、報告・質問・返信を預かっているか */
  holding: boolean;
  /** 今が夜で、人間が「今夜は続ける」にしているか */
  open: boolean;
  /** 夜の終わり(7時)。昼は null */
  until: string | null;
  /** 預かっているタスクの数 */
  count: number;
}

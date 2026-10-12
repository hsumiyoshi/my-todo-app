/**
 * スマホの画面(縦レイアウト)を使う条件。CSS の @media と同じ条件をここに置く。
 * 幅 700px 以下に加え、指で操作する高さ 500px 以下の画面(スマホを横にした時)も縦と同じ画面にする。
 * 横向きで PC の表示を使うと、サイドバーやカレンダーが低い画面に収まらなかった
 */
export const PHONE_MQ = "(max-width: 700px), (pointer: coarse) and (max-height: 500px)";
/** PHONE_MQ の逆(PC の表示) */
export const DESKTOP_MQ = "(min-width: 701px) and (pointer: fine), (min-width: 701px) and (min-height: 501px)";

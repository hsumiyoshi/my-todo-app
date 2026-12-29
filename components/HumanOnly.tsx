"use client";

import { useSecretaryName } from "./secretaryName";

/** 次の日にやる物を選ぶ質問(#1834)に、選ぶとどうなるかを1行で出す */
export function NextDayLine({ on }: { on?: boolean | null }) {
  return on ? <p className="question-nextday">選んだタスクは、次の朝「今日やる」に入ります</p> : null;
}

/**
 * 本人だけ(#1336)。聞いた AI が「人間が自分で決める種類」と印を付けた質問に出す、小さな印と1行。
 * 種類: お金が動く・外に出す・家族・決まりそのもの・売買・本線の向き・健康・アカウントの安全。
 * 秘書(#1371 で受付・秘書長・クローンをまとめた)は、この質問に答えず、下書きも作らない(lib/clone/guard.ts)
 */
export function HumanOnlyLine({ on }: { on?: boolean | null }) {
  const name = useSecretaryName();
  if (!on) return null;
  return (
    <p className="question-humanonly">
      <span className="humanonly-badge">本人だけ</span>
      <span className="humanonly-note">あなたが決める質問です。{name}は答えません</span>
    </p>
  );
}

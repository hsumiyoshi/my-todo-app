"use client";

import { useChiefAskCount } from "./chiefAsks";
import { useSecretaryName } from "./secretaryName";

/**
 * 秘書からの質問(#1336)の、答えていない数の小さな印。秘書の窓を開くボタン(右の列・AI の画面・スマホの丸いボタン)に付ける。
 * 0の時は出さない。数は components/chiefAsks.ts が1か所で持つ
 */
export function ChiefAskCount() {
  const n = useChiefAskCount();
  const name = useSecretaryName();
  if (n <= 0) return null;
  return (
    <span className="chat-ask-count" title={`${name}からの質問 ${n}件`} aria-label={`${name}からの質問 ${n}件`}>
      {n}
    </span>
  );
}

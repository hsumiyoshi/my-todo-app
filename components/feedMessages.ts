/**
 * AIの番・完了のやりとりで、たたんだ時に出す発言(#278)。
 * 人間の最後の発言の後のAIの発言は、全部出す。無ければ(1件だけなら)最後の1件を出す。
 * 最後の1件だけを出していたので、#269 で人間の問いへの答えが、後の途中報告の陰に隠れた
 */
export function compactMessages<M extends { actor: string; at: string }>(messages: M[], lastHumanAt: string | null): M[] {
  const after = lastHumanAt ? messages.filter((m) => m.actor.startsWith("ai:") && m.at > lastHumanAt) : [];
  return after.length > 1 ? after : messages.slice(-1);
}

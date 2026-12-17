import { actorInfo } from "./types";

/**
 * 計画の次の段(#878)を、ホームの「走っている計画」とほかの欄で共に使う物。
 * 2つの部品が互いを読み込まないよう、ここに置く
 */

/** 段を誰がやるか。AIは呼び名、名指しの無いAIは「AI(誰でも)」、それ以外は自分 */
export function whoOf(s: { assigneeType: string | null; assigneeId: string | null; claimedBy: string | null }): { label: string; ai: boolean } {
  if (s.assigneeType !== "ai") return { label: "自分", ai: false };
  const owner = s.assigneeId ?? (s.claimedBy?.startsWith("ai:") ? s.claimedBy.slice(3) : null);
  return { label: owner ? actorInfo(`ai:${owner}`).label : "AI(誰でも)", ai: true };
}

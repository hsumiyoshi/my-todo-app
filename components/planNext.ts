import type { ThreePick } from "@/lib/todayThree";
import { actorInfo } from "./types";

/**
 * 計画の次の段(#878)を、今日の3つとホームの「走っている計画」で共に使う物。
 * 2つの部品が互いを読み込まないよう、ここに置く
 */

/**
 * ほかの欄(ホームの「走っている計画」)から、今日の3つへ1つ入れる合図。
 * detail.handled を今日の3つが立てる。立たなければ、カードがまだ無い(読み込み中など)
 */
export const THREE_ADD_EVENT = "todo:three:add";
export interface ThreeAddDetail {
  pick: ThreePick;
  handled?: boolean;
  /** 夜は入れない(今日をしめる時間。次の朝の案に出る) */
  evening?: boolean;
}

/** 段を誰がやるか。AIは呼び名、名指しの無いAIは「AI(誰でも)」、それ以外は自分 */
export function whoOf(s: { assigneeType: string | null; assigneeId: string | null; claimedBy: string | null }): { label: string; ai: boolean } {
  if (s.assigneeType !== "ai") return { label: "自分", ai: false };
  const owner = s.assigneeId ?? (s.claimedBy?.startsWith("ai:") ? s.claimedBy.slice(3) : null);
  return { label: owner ? actorInfo(`ai:${owner}`).label : "AI(誰でも)", ai: true };
}

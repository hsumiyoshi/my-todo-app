import { NextRequest } from "next/server";
import { guarded } from "@/lib/three/http";
import { hideWeekPrompt } from "@/lib/three/promptHide";

export const dynamic = "force-dynamic";

/**
 * 「今週の目標を選ぶ」の欄を閉じる(#1496)。{ scope: week|today, date }。week は「決めた」(その週)、today は「あとで」(その日)。
 * 印はデータベースに残すので、どの端末で押しても全部の端末で閉じる。人間だけ
 */
export async function POST(req: NextRequest) {
  return guarded(req, (b) => ({ hidden: hideWeekPrompt(b.scope, b.date) }));
}

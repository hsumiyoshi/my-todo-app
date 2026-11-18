import { NextRequest } from "next/server";
import { guarded } from "@/lib/three/http";
import { closeDay } from "@/lib/three/store";

export const dynamic = "force-dynamic";

/** 「今日をしめる」{ date, moves: [{ taskId, to: tomorrow|week|drop }], dumps: ["1行", …] }(#730。夜22時〜翌4時) */
export async function POST(req: NextRequest) {
  return guarded(req, (b) => ({ plan: closeDay(b.date, { moves: b.moves, dumps: b.dumps }) }));
}

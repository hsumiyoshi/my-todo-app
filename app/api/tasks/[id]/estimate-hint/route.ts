import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { estimateHintFor } from "@/lib/estimateHint";

type Params = { params: Promise<{ id: string }> };

/**
 * 見積りの案(#1539)を返す。{ hint } で、案が無い時は null。
 * 人間の画面だけが読む(案の元に、ほかの持ち場のタスクの題名が入るため。AI には渡さない)
 */
export async function GET(req: NextRequest, { params }: Params) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "見積りの案は、人間の画面だけが読みます" }, { status: 403 });
  const { id } = await params;
  return NextResponse.json({ hint: estimateHintFor(id) });
}

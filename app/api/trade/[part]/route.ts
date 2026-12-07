import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { readBoard, readEquity, readNotes, readSummary, readTrades, TradeError, tradeConfig } from "@/lib/trade/client";

export const dynamic = "force-dynamic";

/**
 * トレードの記録と振り返り(#892)。ページを開くたびに、二人三脚のサーバーを読んで返す(データベースには残さない)。
 * 人間の画面だけが使う。AI は二人三脚のサーバーを、自分の鍵で直に読む
 * part: summary(口座の様子) / equity(有効証拠金の推移) / trades(売買の記録と見解) / notes(会議の情報) / board(盤面の数字) / status(つないでいるか)
 */
const READERS: Record<string, (q: URLSearchParams) => Promise<unknown>> = {
  summary: () => readSummary(),
  equity: (q) => readEquity(Math.min(Math.max(Number(q.get("days")) || 30, 1), 90)),
  trades: (q) => readTrades(Math.min(Math.max(Number(q.get("days")) || 90, 7), 365)),
  notes: () => readNotes(),
  board: () => readBoard(),
};

export async function GET(req: NextRequest, { params }: { params: Promise<{ part: string }> }) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "トレードの画面の口は人間の画面だけが使えます" }, { status: 403 });
  const { part } = await params;
  if (part === "status") return NextResponse.json({ connected: !!tradeConfig() }, { headers: { "Cache-Control": "no-store" } });
  const reader = READERS[part];
  if (!reader) return NextResponse.json({ error: "not found" }, { status: 404 });
  try {
    return NextResponse.json(await reader(req.nextUrl.searchParams), { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof TradeError) {
      // 上限の時は、読み直せるまでの秒数も返す(#1100。画面がその頃に自動で読み直す)
      if (e.retryAfter) return NextResponse.json({ error: e.message, retryAfter: e.retryAfter }, { status: e.status, headers: { "Retry-After": String(e.retryAfter) } });
      // 休んでいたサーバーが起きる途中の時は、その印も返す(#1176。画面が少し待って1回だけ読み直す)
      return NextResponse.json({ error: e.message, ...(e.waking ? { waking: true } : {}) }, { status: e.status });
    }
    throw e;
  }
}

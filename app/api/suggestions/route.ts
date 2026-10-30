import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { listOpenSuggestions } from "@/lib/suggest/store";

export const dynamic = "force-dynamic";

/** 答え待ちのAIのおすすめ(#401)。人間の画面だけ(AIは MCP の get_suggestion_context で読む) */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "おすすめの画面の口は人間の画面だけが使えます。AIは MCP の get_suggestion_context を使ってください" }, { status: 403 });
  return NextResponse.json({ suggestions: listOpenSuggestions() });
}

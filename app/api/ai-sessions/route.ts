import { NextRequest, NextResponse } from "next/server";
import { anonymousWriteError, authenticateApi } from "@/lib/auth";
import { getAiAliases, setAiAlias } from "@/lib/aliases";
import { knownAiSessions } from "@/lib/tasks";

/** 担当に選べるAIセッションと、その呼び名(タスク詳細の「担当」の選択肢と、画面に出す名前) */
export async function GET(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({ sessions: knownAiSessions(), aliases: getAiAliases() });
}

/** 呼び名を付け替える。{ id: "claude-code:haruki", alias: "事業AI" }。空文字で外す。付け替えは人間だけ(AIがほかのAIを名乗れないように。#329) */
export async function PUT(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "呼び名を付け替えられるのは人間だけです" }, { status: 403 });
  const anonymous = anonymousWriteError(actor);
  if (anonymous) return NextResponse.json({ error: anonymous }, { status: 400 });
  const body = await req.json().catch(() => null);
  if (typeof body?.id !== "string" || typeof body?.alias !== "string") {
    return NextResponse.json({ error: "id と alias を文字で渡してください" }, { status: 400 });
  }
  try {
    return NextResponse.json({ aliases: setAiAlias(body.id, body.alias) });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
}

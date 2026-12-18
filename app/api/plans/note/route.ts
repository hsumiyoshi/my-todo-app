import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { setPlanNote } from "@/lib/planNotes";
import { ValidationError } from "@/lib/tasks";

export const dynamic = "force-dynamic";

/**
 * 計画のメモを書く(#736)。{ key, name?, purpose?, finish?, why? }。渡した欄だけを変える。name は画面に出す計画の名前(#1501)。
 * 人間も AI も書ける(AI は MCP の set_plan_note を使う)
 */
export async function PUT(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  try {
    const note = setPlanNote(body?.key, { name: body?.name, purpose: body?.purpose, finish: body?.finish, why: body?.why }, actor);
    return NextResponse.json({ note });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

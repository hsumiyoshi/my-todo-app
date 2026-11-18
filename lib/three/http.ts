import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "../auth";
import { ValidationError } from "../tasks";

/**
 * 今日の3つ(#730)の口は、人間の画面だけ。自分で決めるための場所なので、AI の鍵では断る
 * (週次レビューの答えと同じ。AI は、決めた3つを見ない)
 */
export function humanOnly(req: NextRequest): NextResponse | null {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "今日の3つは人間の画面だけが読み書きできます" }, { status: 403 });
  return null;
}

/** 書き込みの口の共通の形。おかしい物は 400 で、理由を日本語で返す */
export async function guarded(req: NextRequest, run: (body: Record<string, unknown>) => unknown): Promise<NextResponse> {
  const denied = humanOnly(req);
  if (denied) return denied;
  const body = ((await req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  try {
    return NextResponse.json(run(body) ?? {});
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

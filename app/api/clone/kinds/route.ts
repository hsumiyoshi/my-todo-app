import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { ValidationError } from "@/lib/tasks";
import { setKind } from "@/lib/clone/drafts";
import { cloneState } from "@/lib/clone/state";
import { postGrowthLines } from "@/lib/clone/growth";

export const dynamic = "force-dynamic";

/**
 * 秘書(#1261 の段3。#1371 で秘書にまとめた)に任せる種類を、人間が1つずつ入れる・切る・「まだ」と返す。人間だけ(AI の鍵は 403)。
 * POST { kind: "ai:<名前>|question", action: "enable" | "disable" | "decline" }。
 * 任せられるのは質問の種類だけ(報告は人間が選ぶ。#268)。アプリが自分で入れる事は無い
 */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "秘書に任せる種類を決めるのは、人間だけです" }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { kind?: unknown; action?: unknown } | null;
  if (!body) return NextResponse.json({ error: "invalid json body" }, { status: 400 });
  try {
    const kind = setKind(body.kind, body.action);
    // 新しく任せた種類は、窓に育ちの1行を出す(#1371。通知は送らない)
    // 任せた事は残っている。1行を出せなくても、失敗とは返さない(記録だけ残す)
    if (body.action === "enable") {
      try {
        postGrowthLines();
      } catch (e) {
        console.error("growth: post failed", e instanceof Error ? e.message : e);
      }
    }
    return NextResponse.json({ kind, state: cloneState() });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

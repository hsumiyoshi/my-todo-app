import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { restoreTerms } from "@/lib/glossary/store";
import { glossaryError, HUMAN_ONLY } from "@/lib/glossary/http";

/** 消した言葉を戻す(画面の取り消し) { rows }。人間だけ */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: HUMAN_ONLY }, { status: 403 });
  const body = ((await req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  try {
    return NextResponse.json({ restored: restoreTerms(body.rows) });
  } catch (err) {
    return glossaryError(err);
  }
}

import { NextRequest, NextResponse } from "next/server";
import { humanOnly } from "@/lib/lifeplan/http";
import { saveQuestions } from "@/lib/lifeplan/review";
import { LifeplanInputError } from "@/lib/lifeplan/store";

export const dynamic = "force-dynamic";

/** 棚卸しの問いの並びを丸ごと残す(並びに無い問いは外す)。人間の画面だけ */
export async function PUT(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const body = (await req.json().catch(() => null)) as { questions?: unknown } | null;
  try {
    return NextResponse.json({ questions: saveQuestions(body?.questions, new Date().toISOString()) });
  } catch (e) {
    if (e instanceof LifeplanInputError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

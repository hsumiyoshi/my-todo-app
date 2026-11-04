import { NextRequest, NextResponse } from "next/server";
import { humanOnly } from "@/lib/lifeplan/http";
import { setAnswer } from "@/lib/lifeplan/review";
import { LifeplanInputError } from "@/lib/lifeplan/store";

export const dynamic = "force-dynamic";

/** 棚卸しの答えを1つ書く(空にすると消す)。人間の画面だけ */
export async function PUT(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const body = await req.json().catch(() => null);
  try {
    setAnswer(body, new Date().toISOString());
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof LifeplanInputError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

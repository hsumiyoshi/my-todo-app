import { NextRequest, NextResponse } from "next/server";
import { humanOnly } from "@/lib/lifeplan/http";
import { LifeplanInputError, setMoney } from "@/lib/lifeplan/store";

export const dynamic = "force-dynamic";

/** お金の見通しの設定を残す(#495)。人間の画面だけ */
export async function PUT(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const body = await req.json().catch(() => null);
  try {
    return NextResponse.json({ money: setMoney(body, new Date().toISOString()) });
  } catch (e) {
    if (e instanceof LifeplanInputError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

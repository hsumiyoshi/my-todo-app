import { NextRequest, NextResponse } from "next/server";
import { humanOnly } from "@/lib/lifeplan/http";
import { addPerson, getMoney, LifeplanInputError, listNotes, listPeople } from "@/lib/lifeplan/store";
import { listChoices, listPlans } from "@/lib/lifeplan/planStore";
import { todayStr } from "@/lib/tasks";

export const dynamic = "force-dynamic";

/** ライフプラン(#493)の家族と10年ごとのメモ、お金の見通しの設定(#495)、働き方の案と選んだ記録(#496)。人間の画面だけ(lib/lifeplan/http.ts) */
export async function GET(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  return NextResponse.json({ people: listPeople(), notes: listNotes(), money: getMoney(), plans: listPlans(), choices: listChoices(), today: todayStr() });
}

/** 家族を1人足す */
export async function POST(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const body = await req.json().catch(() => null);
  try {
    return NextResponse.json({ person: addPerson(body, new Date().toISOString(), Number(todayStr().slice(0, 4))) });
  } catch (e) {
    if (e instanceof LifeplanInputError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

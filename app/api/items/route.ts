import { NextRequest, NextResponse } from "next/server";
import { humanOnly, inputError } from "@/lib/items/http";
import { addItem, itemChoices, listItems, wakeRested } from "@/lib/items/store";
import { todayStr } from "@/lib/tasks";

export const dynamic = "force-dynamic";

/** もの・こと・人(#893)の一覧。?choices=1 は、タスクの画面で選ぶための名前と分類だけ。人間の画面だけ(lib/items/http.ts) */
export async function GET(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  if (req.nextUrl.searchParams.get("choices") === "1") return NextResponse.json({ items: itemChoices() });
  const today = todayStr();
  wakeRested(today);
  return NextResponse.json({ items: listItems(today, { includeDropped: true }), today });
}

export async function POST(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  try {
    return NextResponse.json({ item: addItem(await req.json().catch(() => null), "human") });
  } catch (e) {
    return inputError(e);
  }
}

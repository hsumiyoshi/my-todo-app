import { NextRequest, NextResponse } from "next/server";
import { humanOnly, idOf, inputError } from "@/lib/items/http";
import { deleteItem, itemDetail, updateItem, wakeRested } from "@/lib/items/store";
import { todayStr } from "@/lib/tasks";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };
const NOT_FOUND = () => NextResponse.json({ error: "not found" }, { status: 404 });

/** 項目の1件と、結び付いたタスク・やったの記録 */
export async function GET(req: NextRequest, { params }: Ctx) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const id = idOf((await params).id);
  if (id === null) return NOT_FOUND();
  const today = todayStr();
  wakeRested(today);
  const d = itemDetail(id, today);
  return d ? NextResponse.json({ ...d, today }) : NOT_FOUND();
}

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const id = idOf((await params).id);
  if (id === null) return NOT_FOUND();
  try {
    updateItem(id, await req.json().catch(() => null), "human");
    return NextResponse.json({ ...itemDetail(id, todayStr())!, today: todayStr() });
  } catch (e) {
    return inputError(e);
  }
}

/** 消す(人間だけ)。結び付いたタスクは消さない */
export async function DELETE(req: NextRequest, { params }: Ctx) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const id = idOf((await params).id);
  if (id === null || !deleteItem(id)) return NOT_FOUND();
  return NextResponse.json({ ok: true });
}

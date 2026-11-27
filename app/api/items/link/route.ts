import { NextRequest, NextResponse } from "next/server";
import { humanOnly, inputError } from "@/lib/items/http";
import { itemOfTask, linkTask } from "@/lib/items/store";

export const dynamic = "force-dynamic";

/** タスクが結び付いた項目(?task=id)。タスクの画面の「項目」の欄が読む */
export async function GET(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const task = req.nextUrl.searchParams.get("task");
  if (!task) return NextResponse.json({ error: "task is required" }, { status: 400 });
  return NextResponse.json({ item: itemOfTask(task) });
}

/** タスクを項目に結び付ける。itemId を null にすると外す */
export async function PUT(req: NextRequest) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const body = ((await req.json().catch(() => null)) ?? {}) as { taskId?: unknown; itemId?: unknown };
  const itemId = body.itemId === null || body.itemId === undefined ? null : typeof body.itemId === "number" ? body.itemId : NaN;
  if (Number.isNaN(itemId)) return NextResponse.json({ error: "項目の番号が読めません" }, { status: 400 });
  try {
    return NextResponse.json({ ...linkTask(body.taskId, itemId, "human"), item: typeof body.taskId === "string" ? itemOfTask(body.taskId) : null });
  } catch (e) {
    return inputError(e);
  }
}

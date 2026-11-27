import { NextRequest, NextResponse } from "next/server";
import { humanOnly, idOf, inputError } from "@/lib/items/http";
import { startStepTask } from "@/lib/items/store";

export const dynamic = "force-dynamic";

/** 計画の段取りの1つ(index は0から)から、項目に結び付いたタスクを起こす */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const id = idOf((await params).id);
  if (id === null) return NextResponse.json({ error: "not found" }, { status: 404 });
  const body = ((await req.json().catch(() => null)) ?? {}) as { index?: unknown };
  if (typeof body.index !== "number" || !Number.isInteger(body.index) || body.index < 0) return NextResponse.json({ error: "段取りの番号が読めません" }, { status: 400 });
  try {
    return NextResponse.json(startStepTask(id, body.index, "human"));
  } catch (e) {
    return inputError(e);
  }
}

import { NextRequest, NextResponse } from "next/server";
import { humanOnly, idOf, inputError } from "@/lib/items/http";
import { reviewItem } from "@/lib/items/store";
import { todayStr } from "@/lib/tasks";

export const dynamic = "force-dynamic";

/** 週の見直しの選択(動かす・寝かせる・外す・戻す・準備する・今回は何もしない)。人間だけが選ぶ */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = humanOnly(req);
  if (denied) return denied;
  const id = idOf((await params).id);
  if (id === null) return NextResponse.json({ error: "not found" }, { status: 404 });
  const body = ((await req.json().catch(() => null)) ?? {}) as { action?: unknown };
  try {
    return NextResponse.json(reviewItem(id, body.action, "human", todayStr()));
  } catch (e) {
    return inputError(e);
  }
}

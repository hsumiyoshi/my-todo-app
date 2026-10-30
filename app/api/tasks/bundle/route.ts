import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { bundleTasks } from "@/lib/merge";
import { ValidationError } from "@/lib/tasks";

export const dynamic = "force-dynamic";

/** 計画として束ねる(#397)。人間の画面だけ。{ ids, parentId } か { ids, title } */
export async function POST(req: NextRequest) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "まとめるのは人間の画面だけでできます" }, { status: 403 });
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  try {
    return NextResponse.json(bundleTasks(body?.ids, { parentId: body?.parentId, title: body?.title }, actor));
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

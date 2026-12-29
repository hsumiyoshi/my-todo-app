import { NextRequest, NextResponse } from "next/server";
import { authenticateApi } from "@/lib/auth";
import { undoAct } from "@/lib/live/acts";
import { ValidationError } from "@/lib/tasks";

/** POST: 声で変えた物(#1825)を、前の形に戻す。人間の画面だけ */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = authenticateApi(req);
  if (!actor) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (actor !== "human") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  try {
    return NextResponse.json({ act: undoAct(Number((await params).id)) });
  } catch (e) {
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}
